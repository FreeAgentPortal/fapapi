import mongoose, { Document, Schema } from 'mongoose';
import type { AthleteConnections } from '../utils/connections';

export interface IAthlete extends Document {
  _id: mongoose.Types.ObjectId;
  espnid?: string; // ESPN ID, optional for querying espn athlete data
  userId: mongoose.Types.ObjectId;
  fullName: string; 
  contactNumber?: string;
  connections?: AthleteConnections;
  email?: string;
  birthPlace?: {
    city: string;
    state: string;
    country: string;
  };
  links?: {
    text: string;
    shortText: string;
    href: string;
    rel: string[];
    isExternal: boolean;
  }[];
  draft?: {
    year: number;
    round: number;
    pick: number;
    team: string; // Team name or ID
  };
  birthdate?: Date;
  citizenships?: string[]; // Primary country code first, followed by additional citizenships.
  dualCitizenship?: boolean;
  hasPassport?: boolean;
  measurements?: Map<string, string | number>; // e.g., "height": "6'1\""
  metrics?: Map<string, number>; // e.g., "dash40": 4.42
  college?: string;
  positions?: [
    {
      name: string;
      abbreviation: string;
    },
  ];
  agent?: {
    name?: string;
    email?: string;
    phone?: string;
    profile?: mongoose.Types.ObjectId;
    status?: 'invited' | 'active' | 'removed';
    invitedAt?: Date;
    acceptedAt?: Date;
    removedAt?: Date;
  };
  graduationYear?: number;
  bio?: string;
  highSchool?: string;
  awards?: string[];
  sport?: string; // e.g., "basketball", "football", etc.
  league?: string; // e.g., "NBA", "NFL", etc.
  strengths?: string;
  weaknesses?: string;
  experienceYears?: number; // Years of playing experience
  testimony?: string;
  profileImageUrl?: string;
  isActive?: boolean; // Whether the athlete is currently active
  isTestAccount?: boolean;
  highlightVideos?: string[]; // Max 5
  diamondRating?: number; // 1–5, assigned by scouts later
  createdAt: Date;
  updatedAt: Date;
}

const AthleteSchema = new Schema<IAthlete>(
  {
    userId: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      index: true,
    }, 
    league: { type: String },
    espnid: { type: String, unique: true, sparse: true }, // ESPN ID for querying athlete data
    fullName: { type: String, required: true },
    sport: { type: String, trim: true, lowercase: true, default: 'football' },
    contactNumber: { type: String },
    connections: {
      type: new Schema<AthleteConnections>({
        whatsapp: String, instagram: String, x: String, tiktok: String,
        facebook: String, linkedin: String, youtube: String,
      }, { _id: false }),
      select: false,
    },
    email: { type: String, lowercase: true, trim: true },
    birthPlace: {
      city: { type: String },
      state: { type: String },
      country: { type: String },
    },
    birthdate: { type: Date },
    citizenships: { type: [String], default: undefined, select: false },
    dualCitizenship: { type: Boolean, select: false },
    hasPassport: { type: Boolean, select: false },
    measurements: {
      type: Map,
      of: Schema.Types.Mixed,
      default: {},
    },
    agent: {
      name: { type: String },
      email: { type: String },
      phone: { type: String },
      profile: { type: Schema.Types.ObjectId, ref: 'AgentProfile' },
      status: { type: String, enum: ['invited', 'active', 'removed'] },
      invitedAt: { type: Date },
      acceptedAt: { type: Date },
      removedAt: { type: Date },
    },
    links: [
      {
        text: { type: String, required: true },
        shortText: { type: String, required: true },
        href: { type: String, required: true },
        rel: { type: [String], default: [] },
        isExternal: { type: Boolean, default: false },
      },
    ],
    draft: {
      year: { type: Number, min: 1900, max: new Date().getFullYear() },
      round: { type: Number, min: 1 },
      pick: { type: Number, min: 1 },
      team: { type: String }, // Team name or ID
    },
    graduationYear: { type: Number, min: 1900, max: new Date().getFullYear() + 10 },
    bio: { type: String, maxlength: 500 }, // Short bio or description
    experienceYears: { type: Number, min: 0, default: 0 },
    metrics: {
      type: Map,
      of: Number,
      default: {},
      validate: {
        validator: function (metrics: Map<string, number>) {
          return Array.from(metrics.values()).every((val) => typeof val === 'number');
        },
        message: 'All metric values must be numbers.',
      },
    },

    college: { type: String },
    positions: [
      {
        name: { type: String },
        abbreviation: { type: String },
      },
    ],
    highSchool: { type: String },
    awards: [{ type: String }],
    strengths: { type: String },
    weaknesses: { type: String },
    testimony: { type: String },

    profileImageUrl: { type: String },
    highlightVideos: {
      type: [String],
      validate: {
        validator: function (videos: string[]) {
          return videos.length <= 5;
        },
        message: 'You may upload up to 5 highlight videos only.',
      },
    },
    isActive: { type: Boolean, default: true }, // Whether the athlete is currently active
    isTestAccount: { type: Boolean, default: false },
    diamondRating: { type: Number, min: 1, max: 5 },
  },
  { timestamps: true }
);

export const AthleteModel = mongoose.model<IAthlete>('AthleteProfile', AthleteSchema);
