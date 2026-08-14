import { DataSource } from 'typeorm';
import {
  Business,
  Category,
  Product,
  BusinessSchedule,
  BusinessPaymentStatus,
} from '../apps/business/src/entities/business.entity';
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
  entities: [Business, Category, Product, BusinessSchedule],
  synchronize: false,
});

async function seed() {
  try {
    await AppDataSource.initialize();
    console.log('Data Source has been initialized!');

    const categoryRepo = AppDataSource.getRepository(Category);
    const businessRepo = AppDataSource.getRepository(Business);
    const productRepo = AppDataSource.getRepository(Product);

    // 1. Seed Categories
    console.log('Seeding categories...');
    const categoriesData = [
      { name: 'Restaurantes', imageUrl: 'assets/categories/restaurantes.png' },
      { name: 'Mercados', imageUrl: 'assets/categories/mercados.png' },
      { name: 'Farmacias', imageUrl: 'assets/categories/farmacias.png' },
      { name: 'Mascotas', imageUrl: 'assets/categories/mascotas.png' },
      { name: 'Pastelerías', imageUrl: 'assets/categories/pastelerias.png' },
      { name: 'Licorerías', imageUrl: 'assets/categories/licorerias.png' },
    ];

    const savedCategories = [];
    for (const cat of categoriesData) {
      let category = await categoryRepo.findOneBy({ name: cat.name });
      if (!category) {
        category = categoryRepo.create(cat);
        await categoryRepo.save(category);
      }
      savedCategories.push(category);
    }

    // 2. Seed Businesses
    console.log('Seeding businesses...');
    const businessesData = [
      {
        name: 'Burger King',
        category: 'Restaurantes',
        description: 'Las mejores hamburguesas a la parrilla.',
        address: 'Av. Principal 123',
        zone: 'Norte',
        latitude: -17.7833,
        longitude: -63.1821,
        isOpen: true,
        imageUrl:
          'https://encrypted-tbn0.gstatic.com/images?q=tbn:ANd9GcT6l6uX_m8X3_rZzX5VzX5VzX5VzX5VzX5VzX5VzX5VzX5VzX5VzX5VzX5VzX5VzX5VzX5V',
        rating: 4.5,
      },
      {
        name: 'Farmacorp',
        category: 'Farmacias',
        description: 'Salud y bienestar a tu alcance.',
        address: 'Calle 7 Este',
        zone: 'Centro',
        latitude: -17.784,
        longitude: -63.181,
        isOpen: true,
        imageUrl:
          'https://encrypted-tbn0.gstatic.com/images?q=tbn:ANd9GcT6l6uX_m8X3_rZzX5VzX5VzX5VzX5VzX5VzX5VzX5VzX5VzX5VzX5VzX5VzX5VzX5VzX5V',
        rating: 4.8,
      },
      {
        name: 'Supermercado Fidalga',
        category: 'Mercados',
        description: 'Todo lo que necesitas para tu hogar.',
        address: 'Anillo 2 y Av. Banzer',
        zone: 'Equipetrol',
        latitude: -17.775,
        longitude: -63.19,
        isOpen: true,
        imageUrl:
          'https://encrypted-tbn0.gstatic.com/images?q=tbn:ANd9GcT6l6uX_m8X3_rZzX5VzX5VzX5VzX5VzX5VzX5VzX5VzX5VzX5VzX5VzX5VzX5VzX5VzX5V',
        rating: 4.2,
      },
    ];

    const savedBusinesses = [];
    for (const biz of businessesData) {
      let business = await businessRepo.findOneBy({ name: biz.name });
      if (!business) {
        business = businessRepo.create({
          ...biz,
          paymentStatus: BusinessPaymentStatus.PAID,
          monthlyBaseFee: 100,
        });
        await businessRepo.save(business);
      }
      savedBusinesses.push(business);
    }

    // 3. Seed Products
    console.log('Seeding products...');
    const productsData = [
      {
        name: 'Whopper Clásica',
        description:
          'Hamburguesa con carne a la parrilla, tomate, lechuga y mayonesa.',
        price: 45,
        business: savedBusinesses[0],
        category: savedCategories[0],
      },
      {
        name: 'Papas Fritas Grandes',
        description: 'Porción grande de papas fritas crocantes.',
        price: 15,
        business: savedBusinesses[0],
        category: savedCategories[0],
      },
      {
        name: 'Paracetamol 500mg',
        description: 'Caja de 10 tabletas.',
        price: 10,
        business: savedBusinesses[1],
        category: savedCategories[2],
      },
      {
        name: 'Leche Pil 1L',
        description: 'Leche entera natural.',
        price: 6,
        business: savedBusinesses[2],
        category: savedCategories[1],
      },
    ];

    for (const prod of productsData) {
      const existingProduct = await productRepo.findOneBy({
        name: prod.name,
        business: { id: prod.business.id },
      });
      if (!existingProduct) {
        const product = productRepo.create(prod);
        await productRepo.save(product);
      }
    }

    console.log('Seeding completed successfully!');
    process.exit(0);
  } catch (error) {
    console.error('Error during seeding:', error);
    process.exit(1);
  }
}

seed();
