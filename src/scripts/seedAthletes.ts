import axios from 'axios';
import dotenv from 'dotenv';
import { AthleteModel } from '../modules/profiles/athlete/models/AthleteModel';
import { getEspnLinks } from '../modules/profiles/athlete/utils/espnLinks';
import mongoose from 'mongoose';

dotenv.config();

const fetchAthleteList = async (url: string) => {
  const response = await axios.get(url);
  return response.data.items; // Assuming ESPN uses 'items' array
};

const fetchAthleteDetail = async (ref: string) => {
  const response = await axios.get(ref);
  return response.data;
};

const mapAthleteData = (data: any) => ({
  espnid: data.id,
  fullName: data.fullName,
  firstName: data.firstName,
  lastName: data.lastName,
  displayName: data.displayName,
  age: data.age,
  birthdate: data.dateOfBirth,
  active: data.active,
  measurements: {
    height: data.height,
    weight: data.weight,
  },
  // for testing purposes we will create a mock of metrics
  metrics: {
    // set random values so we can test the search functionality
    // dash40: Math.random() * (5 - 4) + 4, //
    // benchPress: Math.floor(Math.random() * (30 - 20 + 1)) + 20, // Random value between 20 and 30
    // verticalJump: Math.floor(Math.random() * (40 - 30 + 1)) + 30, // Random value between 30 and 40
    // broadJump: Math.floor(Math.random() * (120 - 100 + 1)) + 100, // Random value between 100 and 120
    // threeCone: Math.random() * (8 - 6) + 6, // Random value between 6 and 8
    // shuttle: Math.random() * (5 - 4) + 4, // Random value between 4 and 5
  },
  birthPlace: data.birthPlace,
  draft: data.draft
    ? {
        year: data.draft.year,
        round: data.draft.round,
        selection: data.draft.selection,
        displayText: data.draft.displayText,
      }
    : undefined,
  positions: {
    name: data.position?.name,
    abbreviation: data.position?.abbreviation,
  },
  experienceYears: data.experience?.years,
  profileImageUrl: data.headshot?.href,
  links: getEspnLinks(String(data.id), data.links ?? []),
});

const seedAthletes = async () => {
  try {
    await mongoose.connect(process.env.MONGO_URI as string);
    console.info('🔗 Connected to MongoDB');
    const list = await fetchAthleteList('https://sports.core.api.espn.com/v2/sports/football/leagues/nfl/athletes?limit=100&active=true&page=2');
    console.info(`Fetched ${list.length} athletes from ESPN API`);

    const athletes = await Promise.all(
      list.map(async (athlete: any) => {
        const detail = await fetchAthleteDetail(athlete.$ref);
        return mapAthleteData(detail);
      })
    );

    console.info(`Mapped ${athletes.length} athletes`);

    // Keep existing profiles and their timestamps untouched on every seed run.
    const now = new Date();
    const result = await AthleteModel.bulkWrite(
      athletes.map((athlete) => ({
        updateOne: {
          filter: { espnid: athlete.espnid },
          update: { $setOnInsert: { ...athlete, createdAt: now, updatedAt: now } },
          timestamps: false,
          upsert: true,
        },
      }))
    );
    console.info(`Inserted ${result.upsertedCount} athletes, skipped ${result.matchedCount} existing profiles`);
  } catch (error) {
    console.error('Error seeding athletes:', error);
  } finally {
    await mongoose.disconnect();
  }
};

seedAthletes().catch(console.error);
