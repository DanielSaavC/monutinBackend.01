import { DataSource } from 'typeorm';
import { User, UserRole } from '../apps/auth/src/entities/user.entity';
import * as fs from 'fs';
import * as path from 'path';

// Manual .env parsing to avoid external dependencies
function loadEnv() {
  const envPath = path.resolve(process.cwd(), '.env');
  if (fs.existsSync(envPath)) {
    const envFile = fs.readFileSync(envPath, 'utf-8');
    envFile.split('\n').forEach((line) => {
      const [key, value] = line.split('=');
      if (key && value) {
        process.env[key.trim()] = value.trim();
      }
    });
  }
}

loadEnv();

const AppDataSource = new DataSource({
  type: 'postgres',
  host: process.env.DB_HOST || 'localhost',
  port: parseInt(process.env.DB_PORT || '5432'),
  username: process.env.DB_USERNAME || 'hamui_user',
  password: process.env.DB_PASSWORD || 'hamui_password',
  database: process.env.DB_NAME || 'hamui_db',
  entities: [User],
  synchronize: false,
});

async function setRole() {
  const username = process.argv[2];
  const role = process.argv[3] as UserRole;
  const businessId = process.argv[4];

  if (!username || !role) {
    console.error(
      'Usage: pnpm ts-node scripts/set-role.ts <username> <admin|user|business|deliveryCompany|delivery> [businessId]',
    );
    process.exit(1);
  }

  try {
    await AppDataSource.initialize();
    const userRepo = AppDataSource.getRepository(User);

    const user = await userRepo.findOneBy({ username });
    if (!user) {
      console.error(`User ${username} not found.`);
      process.exit(1);
    }

    // Initialize arrays if null
    if (!user.roles) user.roles = [];
    if (!user.businessIds) user.businessIds = [];

    // Add role if not already present
    if (!user.roles.includes(role)) {
      user.roles.push(role);
      console.log(`Added role: ${role}`);
    }

    // Add businessId if provided and not present
    if (businessId && !user.businessIds.includes(businessId)) {
      user.businessIds.push(businessId);
      console.log(`Linked to business: ${businessId}`);
    }

    await userRepo.save(user);

    console.log(
      `Successfully updated ${username}. Current roles: ${user.roles.join(', ')}. Businesses: ${user.businessIds.join(', ')}`,
    );
    process.exit(0);
  } catch (error) {
    console.error('Error:', error);
    process.exit(1);
  }
}

setRole();
