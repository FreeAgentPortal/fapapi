import { Request, Response } from 'express';
import { RegisterHandler } from '../handlers/RegisterHandler';
import { eventBus } from '../../../lib/eventBus';
import { AuthenticationHandler } from '../handlers/AuthenticationHandler';
import { AuthenticatedRequest } from '../../../types/AuthenticatedRequest';
import { PasswordRecoveryHandler } from '../handlers/PasswordRecoveryHandler';
import error from '../../../middleware/error';
import logger from '../../../utils/logger';

export default class AuthService {
  constructor(
    private readonly authHandler: AuthenticationHandler,
    private readonly passwordRecoveryHandler: PasswordRecoveryHandler,
    private readonly createRegisterHandler: () => RegisterHandler
  ) {}

  public register = async (req: Request, res: Response): Promise<Response> => {
    try {
      // RegisterHandler holds the user and profile references for one signup.
      const result = await this.createRegisterHandler().execute(req.body);

      eventBus.publish('email.verify', {
        user: result.user,
      });

      result.user = null;
      return res.status(201).json(result);
    } catch (err: any) {
      logger.error({ err }, '[AuthService] Registration failed.');
      return error(err, req, res);
    }
  };

  public login = async (req: Request, res: Response): Promise<Response> => {
    try {
      const result = await this.authHandler.login(req);
      return res.status(200).json(result);
    } catch (err: any) {
      logger.error({ err }, '[AuthService] Login failed.');
      return error(err, req, res);
    }
  };

  public getMe = async (req: Request, res: Response): Promise<Response> => {
    try {
      const result = await this.authHandler.getMe(req as AuthenticatedRequest);
      return res.status(200).json({ success: true, ...result });
    } catch (err: any) {
      logger.error({ err }, '[AuthService] Failed to resolve current user.');
      return error(err, req, res);
    }
  };

  public forgotPassword = async (req: Request, res: Response): Promise<Response> => {
    try {
      const result = await this.passwordRecoveryHandler.requestReset(req.body.email);

      // Only emit event if a user was found and token generated
      if (result.success) {
        eventBus.publish('password.reset.requested', {
          email: result.email!,
          token: result.token!,
        });
      }

      return res.status(200).json({ message: 'Recovery email sent' });
    } catch (err: any) {
      logger.error({ err }, '[AuthService] Forgot password failed.');
      return error(err, req, res);
    }
  };

  public resetPassword = async (req: Request, res: Response): Promise<Response> => {
    try {
      const { token, password } = req.body;
      const user = await this.passwordRecoveryHandler.resetPassword(token, password);
      // Emit event for password reset
      eventBus.publish('password.reset.complete', {
        user,
      });
      return res.status(200).json({ message: 'Password reset successful' });
    } catch (err: any) {
      logger.error({ err }, '[AuthService] Reset password failed.');
      return error(err, req, res);
    }
  };

  public verifyEmail = async (req: Request, res: Response): Promise<Response> => {
    try {
      const result = await this.createRegisterHandler().verifyEmail(req.body.token as any);

      // Emit event for email verification
      eventBus.publish('email.verified', {
        user: result.user,
      });

      return res.status(200).json(result);
    } catch (err: any) {
      logger.error({ err }, '[AuthService] Email verification failed.');
      return error(err, req, res);
    }
  };

  public resendVerificationEmail = async (req: Request, res: Response): Promise<Response> => {
    try {
      const { email } = req.body;
      if (!email) {
        return res.status(400).json({ error: 'Email is required' });
      }
      const result = await this.createRegisterHandler().setEmailVerificationToken(email);

      // Emit event for resending verification email
      eventBus.publish('email.verify', {
        user: result.user,
      });

      return res.status(200).json({ success: true, message: 'Verification email sent', token: result.token });
    } catch (err: any) {
      logger.error({ err }, '[AuthService] Resend verification email failed.');
      return error(err, req, res);
    }
  };

  public recaptcha = async (req: Request, res: Response): Promise<Response> => {
    try {
      const result = await this.authHandler.recaptchaVerify(req);
      return res.status(200).json(result);
    } catch (err: any) {
      logger.error({ err }, '[AuthService] Recaptcha verification failed.');
      return error(err, req, res);
    }
  };

  public checkEmail = async (req: Request, res: Response): Promise<Response> => {
    try {
      const { email } = req.body;
      if (!email) {
        return res.status(400).json({ error: 'Email is required' });
      }

      // const exists = await this.authHandler.checkEmailExists(email);
      return res.status(200).json({
        // exists
      });
    } catch (err: any) {
      logger.error({ err }, '[AuthService] Check email failed.');
      return error(err, req, res);
    }
  };
}
