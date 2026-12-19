import { ObjectId } from 'mongodb';
import { config } from '../src/config/index.js';
import { connect, disconnect } from '../src/db/client.js';
import { ensureSchema } from '../src/db/indexes.js';
import { AuthService } from '../src/services/auth-service.js';
import type { TeamDocument } from '../src/domain/types.js';
import { createLogger } from '../src/util/logger.js';

const log = createLogger('seed');

const TEAMS: Omit<TeamDocument, '_id' | 'updatedAt'>[] = [
  {
    code: 'CSK',
    name: 'Chennai Super Kings',
    shortName: 'Super Kings',
    city: 'Chennai',
    homeGround: 'M. A. Chidambaram Stadium',
    captain: 'Ruturaj Gaikwad',
    coach: 'Stephen Fleming',
    titles: 5,
    accentColor: '#f9cd05',
    squad: [
      { name: 'Ruturaj Gaikwad', role: 'Batter', country: 'India' },
      { name: 'Ravindra Jadeja', role: 'All-rounder', country: 'India' },
      { name: 'Matheesha Pathirana', role: 'Bowler', country: 'Sri Lanka' },
      { name: 'MS Dhoni', role: 'Wicketkeeper', country: 'India' },
    ],
    stats: { played: 0, won: 0, lost: 0, points: 0, netRunRate: 0, position: 1 },
  },
  {
    code: 'MI',
    name: 'Mumbai Indians',
    shortName: 'Paltan',
    city: 'Mumbai',
    homeGround: 'Wankhede Stadium',
    captain: 'Hardik Pandya',
    coach: 'Mahela Jayawardene',
    titles: 5,
    accentColor: '#045093',
    squad: [
      { name: 'Rohit Sharma', role: 'Batter', country: 'India' },
      { name: 'Jasprit Bumrah', role: 'Bowler', country: 'India' },
      { name: 'Suryakumar Yadav', role: 'Batter', country: 'India' },
      { name: 'Tilak Varma', role: 'Batter', country: 'India' },
    ],
    stats: { played: 0, won: 0, lost: 0, points: 0, netRunRate: 0, position: 2 },
  },
  {
    code: 'RCB',
    name: 'Royal Challengers Bengaluru',
    shortName: 'Challengers',
    city: 'Bengaluru',
    homeGround: 'M. Chinnaswamy Stadium',
    captain: 'Rajat Patidar',
    coach: 'Andy Flower',
    titles: 1,
    accentColor: '#d1171b',
    squad: [
      { name: 'Virat Kohli', role: 'Batter', country: 'India' },
      { name: 'Phil Salt', role: 'Wicketkeeper', country: 'England' },
      { name: 'Josh Hazlewood', role: 'Bowler', country: 'Australia' },
      { name: 'Krunal Pandya', role: 'All-rounder', country: 'India' },
    ],
    stats: { played: 0, won: 0, lost: 0, points: 0, netRunRate: 0, position: 3 },
  },
  {
    code: 'KKR',
    name: 'Kolkata Knight Riders',
    shortName: 'Knight Riders',
    city: 'Kolkata',
    homeGround: 'Eden Gardens',
    captain: 'Ajinkya Rahane',
    coach: 'Chandrakant Pandit',
    titles: 3,
    accentColor: '#3a225d',
    squad: [
      { name: 'Sunil Narine', role: 'All-rounder', country: 'West Indies' },
      { name: 'Andre Russell', role: 'All-rounder', country: 'West Indies' },
      { name: 'Rinku Singh', role: 'Batter', country: 'India' },
      { name: 'Varun Chakravarthy', role: 'Bowler', country: 'India' },
    ],
    stats: { played: 0, won: 0, lost: 0, points: 0, netRunRate: 0, position: 4 },
  },
  {
    code: 'SRH',
    name: 'Sunrisers Hyderabad',
    shortName: 'Sunrisers',
    city: 'Hyderabad',
    homeGround: 'Rajiv Gandhi International Stadium',
    captain: 'Pat Cummins',
    coach: 'Daniel Vettori',
    titles: 1,
    accentColor: '#f26522',
    squad: [
      { name: 'Travis Head', role: 'Batter', country: 'Australia' },
      { name: 'Abhishek Sharma', role: 'All-rounder', country: 'India' },
      { name: 'Heinrich Klaasen', role: 'Wicketkeeper', country: 'South Africa' },
      { name: 'Pat Cummins', role: 'Bowler', country: 'Australia' },
    ],
    stats: { played: 0, won: 0, lost: 0, points: 0, netRunRate: 0, position: 5 },
  },
  {
    code: 'RR',
    name: 'Rajasthan Royals',
    shortName: 'Royals',
    city: 'Jaipur',
    homeGround: 'Sawai Mansingh Stadium',
    captain: 'Sanju Samson',
    coach: 'Rahul Dravid',
    titles: 1,
    accentColor: '#ea1a85',
    squad: [
      { name: 'Sanju Samson', role: 'Wicketkeeper', country: 'India' },
      { name: 'Yashasvi Jaiswal', role: 'Batter', country: 'India' },
      { name: 'Jofra Archer', role: 'Bowler', country: 'England' },
      { name: 'Riyan Parag', role: 'All-rounder', country: 'India' },
    ],
    stats: { played: 0, won: 0, lost: 0, points: 0, netRunRate: 0, position: 6 },
  },
  {
    code: 'DC',
    name: 'Delhi Capitals',
    shortName: 'Capitals',
    city: 'Delhi',
    homeGround: 'Arun Jaitley Stadium',
    captain: 'Axar Patel',
    coach: 'Hemang Badani',
    titles: 0,
    accentColor: '#17449b',
    squad: [
      { name: 'Axar Patel', role: 'All-rounder', country: 'India' },
      { name: 'KL Rahul', role: 'Wicketkeeper', country: 'India' },
      { name: 'Kuldeep Yadav', role: 'Bowler', country: 'India' },
      { name: 'Tristan Stubbs', role: 'Batter', country: 'South Africa' },
    ],
    stats: { played: 0, won: 0, lost: 0, points: 0, netRunRate: 0, position: 7 },
  },
  {
    code: 'PBKS',
    name: 'Punjab Kings',
    shortName: 'Kings',
    city: 'Mohali',
    homeGround: 'Maharaja Yadavindra Singh Stadium',
    captain: 'Shreyas Iyer',
    coach: 'Ricky Ponting',
    titles: 0,
    accentColor: '#d71920',
    squad: [
      { name: 'Shreyas Iyer', role: 'Batter', country: 'India' },
      { name: 'Arshdeep Singh', role: 'Bowler', country: 'India' },
      { name: 'Prabhsimran Singh', role: 'Wicketkeeper', country: 'India' },
      { name: 'Marcus Stoinis', role: 'All-rounder', country: 'Australia' },
    ],
    stats: { played: 0, won: 0, lost: 0, points: 0, netRunRate: 0, position: 8 },
  },
  {
    code: 'GT',
    name: 'Gujarat Titans',
    shortName: 'Titans',
    city: 'Ahmedabad',
    homeGround: 'Narendra Modi Stadium',
    captain: 'Shubman Gill',
    coach: 'Ashish Nehra',
    titles: 1,
    accentColor: '#1c2b48',
    squad: [
      { name: 'Shubman Gill', role: 'Batter', country: 'India' },
      { name: 'Rashid Khan', role: 'All-rounder', country: 'Afghanistan' },
      { name: 'Jos Buttler', role: 'Wicketkeeper', country: 'England' },
      { name: 'Mohammed Siraj', role: 'Bowler', country: 'India' },
    ],
    stats: { played: 0, won: 0, lost: 0, points: 0, netRunRate: 0, position: 9 },
  },
  {
    code: 'LSG',
    name: 'Lucknow Super Giants',
    shortName: 'Super Giants',
    city: 'Lucknow',
    homeGround: 'Ekana Cricket Stadium',
    captain: 'Rishabh Pant',
    coach: 'Justin Langer',
    titles: 0,
    accentColor: '#0057e7',
    squad: [
      { name: 'Rishabh Pant', role: 'Wicketkeeper', country: 'India' },
      { name: 'Nicholas Pooran', role: 'Batter', country: 'West Indies' },
      { name: 'Ravi Bishnoi', role: 'Bowler', country: 'India' },
      { name: 'Mitchell Marsh', role: 'All-rounder', country: 'Australia' },
    ],
    stats: { played: 0, won: 0, lost: 0, points: 0, netRunRate: 0, position: 10 },
  },
];

const DEMO_USERS = [
  { email: 'rohan@enterprisebot.dev', password: 'Rohan@12345', displayName: 'Rohan Mehta' },
  { email: 'priya@enterprisebot.dev', password: 'Priya@12345', displayName: 'Priya Nair' },
];

async function main(): Promise<void> {
  const repos = await connect();
  await ensureSchema(repos);

  const operations = TEAMS.map((team) => ({
    updateOne: {
      filter: { code: team.code },
      update: { $set: { ...team, updatedAt: new Date() }, $setOnInsert: { _id: new ObjectId() } },
      upsert: true,
    },
  }));
  const result = await repos.teams.bulkWrite(operations, { ordered: false });
  log.info('teams seeded', { inserted: result.upsertedCount, updated: result.modifiedCount });

  const auth = new AuthService(repos);
  const accounts = [
    { ...DEMO_USERS[0]!, role: 'user' as const },
    { ...DEMO_USERS[1]!, role: 'user' as const },
    {
      email: config.ADMIN_EMAIL,
      password: config.ADMIN_PASSWORD,
      displayName: 'Tournament Administrator',
      role: 'admin' as const,
    },
  ];

  for (const account of accounts) {
    const existing = await repos.users.findOne({ email: account.email.toLowerCase() });
    if (existing) {
      log.info('account already present', { email: account.email, role: existing.role });
      continue;
    }
    await auth.register(account);
    log.info('account created', { email: account.email, role: account.role });
  }

  log.info('seed complete', {
    administrator: `${config.ADMIN_EMAIL} / ${config.ADMIN_PASSWORD}`,
    demoUsers: DEMO_USERS.map((user) => `${user.email} / ${user.password}`),
  });
  await disconnect();
}

main().catch((error: unknown) => {
  log.error('seed failed', { reason: error instanceof Error ? error.message : String(error) });
  process.exit(1);
});
