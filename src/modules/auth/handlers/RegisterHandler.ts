import { UserType } from '../model/User';
import mongoose from 'mongoose';
import jwt from 'jsonwebtoken';
import crypto from 'crypto';
import { RoleRegistry } from '../utils/RoleRegistry';
import { ProfileCreationFactory } from '../factory/ProfileCreationFactory';
// import { PaymentService } from '../service/PaymentService';
import BillingAccount, { BillingAccountType } from '../model/BillingAccount';
import createCustomer from '../controller/paymentControllers/createCustomer';
import slugify from 'slugify';
import Notification from '../../notification/model/Notification';
import { ErrorUtil } from '../../../middleware/ErrorUtil';
import { ModelMap } from '../../../utils/ModelMap';
import logger from '../../../utils/logger';

type RegisterInput = {
  email: string;
  password: string;
  roles: string[];
  firstName: string;
  lastName?: string;
  [key: string]: any;
};

export class RegisterHandler {
  private user!: any;
  private profileRefs: Record<string, string | null> = {};
  private customerCreated = false;
  private data!: RegisterInput;
  private billingAccount!: BillingAccountType;
  private modelMap: Record<string, any>;

  /**
   * @description Initializes the RegisterHandler with user data.
   * @param data - An object containing email, password, and roles of the user.
   */
  constructor() {
    this.modelMap = ModelMap;
  }

  /**
   * @description Executes the registration process by creating a user and their profiles, and generating a JWT token.
   * @returns {Promise<{token: string, profileRefs: Record<string, string | null>, billing: {status: string, requiresVaultSetup: boolean}}>}
   * @throws {Error} If any step in the registration process fails.
   */
  public async execute(data: RegisterInput): Promise<{
    user: any;
    token: string;
    profileRefs: Record<string, string | null>;
    billing: { status: string; requiresVaultSetup: boolean };
  }> {
    try {
      this.data = data;
      await this.createUser();
      const afterRegistration = await this.createProfiles();

      const token = jwt.sign(
        {
          userId: this.user._id,
          roles: this.user.role,
          profileRefs: this.profileRefs,
        },
        process.env.JWT_SECRET!,
        { expiresIn: '7d' }
      );
      // query the admin table to get all admins and populate their emails
      // role is an array of strings, so we need to use $in operator
      const admins = await this.modelMap['admin'].find({ role: { $in: ['admin'] } });

      // for each admin, create a notification in the system
      for (const admin of admins) {
        await Notification.insertNotification(
          admin._id as any,
          null as any, // switch this to a centralized admin user id later
          'Registration Event',
          `New user registered: ${this.user.email}`,
          `user_registered`,
          this.user._id as any
        );
      }
      const result = {
        token,
        profileRefs: this.profileRefs,
        billing: {
          status: 'trialing',
          requiresVaultSetup: this.customerCreated,
        },
        user: this.user,
      };

      // Reset state after successful execution
      this.resetState();

      // Run optional imports only once all profiles, billing and the user are saved.
      for (const task of afterRegistration) {
        setImmediate(async () => {
          try {
            await task();
          } catch (err) {
            logger.error({ err }, '[RegistrationHandler] Post-registration task failed.');
          }
        });
      }
      return result;
    } catch (error: any) {
      logger.error({ err: error }, '[RegistrationHandler] Registration failed.');
      // Reset state after failed execution
      this.resetState();
      throw new Error(`Registration failed: ${error.message}`);
    }
  }

  /**
   * @description Creates a new user in the database. It checks if the email is already registered and hashes the password before saving.
   * @throws {Error} If the email is already registered.
   */
  private async createUser() {
    logger.debug({ email: this.data.email }, '[RegistrationHandler] Attempting to create user.');

    const existingUser = await this.modelMap['user'].findOne({ email: this.data.email });
    if (existingUser) {
      throw new Error('Email already registered');
    }

    // create a slug of the user's full name
    const fullName = `${this.data.firstName} ${this.data.lastName || ''}`.trim();
    const sluggedName = slugify(fullName, {
      lower: true,
      strict: true, // removes special characters
      trim: true, // removes leading and trailing whitespace
    });

    this.user = await this.modelMap['user'].create({
      ...this.data,
      role: this.data.roles,
      emailVerificationToken: await crypto.randomBytes(20).toString('hex'),
      emailVerificationExpires: new Date(Date.now() + 3600000), // 1 hour
    });

    // unique tail to the access key to avoid collisions
    const uniqueTail = this.user._id.toString().slice(-6);
    this.user.accessKey = `${sluggedName}-${uniqueTail}`;
    // Note: We'll save the user once at the end of createProfiles() to avoid multiple saves
  }

  /**
   * @description Creates profiles for the user based on their roles. Each role has a specific profile creator that handles the profile creation logic.
   * @throws {Error} If any profile creation fails, it will clean up the user and any created profiles.
   */
  private async createProfiles() {
    const afterRegistration: Array<() => Promise<void>> = [];
    for (const role of this.data.roles) {
      const creator = ProfileCreationFactory.getProfileCreator(role);
      if (!creator) continue;
      // merge in the user's computed fullName so profile creators can default displayName from it
      const profileData = { fullName: this.user.fullName, ...(this.data.profileData?.[role] ?? this.data) };
      try {
        const profile = await creator.createProfile(this.user._id, profileData);
        this.profileRefs[role] = profile.profileId;
        if (profile.afterRegistration) afterRegistration.push(profile.afterRegistration); 

        const roleMeta = RoleRegistry[role];
        if (roleMeta?.isBillable && !this.customerCreated) {
          await this.createBillingAccount(profile.profileId, role);
          this.customerCreated = true;
        }
      } catch (err) {
        logger.error({ err, role, userId: this.user?._id }, '[RegistrationHandler] Failed to create profile.');
        await this.cleanupOnFailure();
        throw new Error(`Failed to create ${role} profile`);
      }
    }

    // Set both profileRefs and accessKey, then save only once
    this.user.profileRefs = this.profileRefs;
    await this.user.save();
    return afterRegistration;
  }

  /**
   * @description Creates a billing account for the user based on their profile and role. However this does not handle the payment method setup, that is handled in the payment service.
   * @throws {Error} If the billing account creation fails.
   * @param profileId - The ID of the profile for which the billing account is being created.
   * @param role - The role of the user for which the billing account is being created.
   */
  private async createBillingAccount(profileId: string, role: string) {
    logger.debug({ profileId, role }, '[RegistrationHandler] Creating billing account.');
    const roleMeta = RoleRegistry[role];
    try {
      this.billingAccount = await BillingAccount.create({
        profileId,
        profileType: role,
        email: this.data.email,
        status: 'active',
        vaulted: false,
        setupFeePaid: !roleMeta.requiresSetupFee, // if the role doesn't require a setup fee, mark it as paid
        payor: this.user._id,
      });
      logger.info({ profileId, role, billingAccountId: this.billingAccount._id }, '[RegistrationHandler] Billing account created.');
    } catch (error: any) {
      logger.error({ err: error, profileId, role }, '[RegistrationHandler] Failed to create billing account.');
      throw new Error(`Failed to create billing account: ${error.message}`);
    }
  }

  /**
   * @description Cleans up the user and their profiles if any step in the registration process fails.
   * This ensures that no partial data is left in the database.
   */
  private async cleanupOnFailure() {
    await Promise.all([
      this.modelMap['user'].findByIdAndDelete(this.user._id),
      BillingAccount.findByIdAndDelete(this.billingAccount?._id),
      ...Object.entries(this.user.profileRefs)
        .filter(([_, pid]) => !!pid) // filter out any null or undefined profile IDs
        .map(([role, pid]) => this.modelMap[role]?.findByIdAndDelete(pid)), // delete profiles by role
    ]);
  }

  /**
   * @Description checks if the email is already registered in the system.
   * @param email - The email to check for registration.
   */
  public async isEmailRegistered(email: string): Promise<boolean> {
    const user = await this.modelMap['user'].findOne({ email }).lean();
    return !!user;
  }

  /**
   * @description Sets verification token and expiration for email verification.
   * @param email - The email to set the verification token for.
   */
  public async setEmailVerificationToken(email: string): Promise<{ token: string; user: UserType }> {
    const user = await this.modelMap['user'].findOne({ email });
    if (!user) throw new Error('User not found');
    const token = await crypto.randomBytes(20).toString('hex');
    const expires = new Date(Date.now() + 3600000); // 1 hour
    user.emailVerificationToken = token;
    user.emailVerificationExpires = expires;
    await user.save();

    return { token, user };
  }

  /**
   * @description Verifies the user's email using the provided token.
   * @param token - The verification token sent to the user's email.
   */
  public async verifyEmail(token: string): Promise<{ message: string; user: UserType }> {
    const user = await this.modelMap['user'].findOne({
      emailVerificationToken: token,
      emailVerificationExpires: { $gt: new Date() },
    });
    if (!user) throw new ErrorUtil('Invalid or expired token', 400);
    user.isEmailVerified = true;
    user.emailVerificationToken = undefined;
    user.emailVerificationExpires = undefined;
    await user.save();
    return { message: 'Email verified successfully', user };
  }

  /**
   * @description Resets all instance state to prevent data bleeding between registrations.
   * This should be called after each execute() call, whether successful or failed.
   */
  private resetState(): void {
    this.user = undefined;
    this.profileRefs = {};
    this.customerCreated = false;
    this.data = undefined as any;
    this.billingAccount = undefined as any;
  }
}
