import mongoose from 'mongoose';
import logger from '../utils/logger.js';

const MAX_RETRIES = 5;
const INITIAL_DELAY = 1000; // 1 second

let listenersAttached = false;

const attachConnectionListeners = () => {
  if (listenersAttached) return;
  mongoose.connection.on('disconnected', () => {
    logger.warn('MongoDB disconnected! Awaiting auto-reconnect...');
  });
  
  mongoose.connection.on('reconnected', () => {
    logger.info('MongoDB reconnected successfully.');
  });
  listenersAttached = true;
};

const connectDB = async (retryCount = 0, poolOptions = {}) => {
  try {
    const useLocal = process.env.USE_LOCAL_DB === 'true';
    const uri = useLocal ? process.env.MONGO_URI_LOCAL : process.env.MONGO_URI;

    if (!uri) {
      throw new Error('MongoDB URI is not defined. Check MONGO_URI in .env');
    }

    const isCosmosRU = uri.includes('cosmos.azure.com') || process.env.MONGO_RETRY_WRITES === 'false';
    const maxPoolSize = poolOptions.maxPoolSize ?? (parseInt(process.env.MONGO_MAX_POOL_SIZE, 10) || 20);
    const minPoolSize = poolOptions.minPoolSize ?? (parseInt(process.env.MONGO_MIN_POOL_SIZE, 10) || 2);

    const conn = await mongoose.connect(uri, {
      serverSelectionTimeoutMS: 5000, // 5s server selection fail-fast
      socketTimeoutMS: 45000,         // Recover from half-open OCI TCP sockets
      heartbeatFrequencyMS: 10000,    // Detect topology/network blips quickly
      retryWrites: !isCosmosRU,       // Resilient writes on OCI blips (Cosmos RU requires false)
      retryReads: true,               // Automatically retry transient read errors
      maxPoolSize,                    // Tuned for 512Mi API pods (and smaller for CronJobs)
      minPoolSize: Math.min(minPoolSize, maxPoolSize),
      maxIdleTimeMS: 60000,           // Close idle connections after 60s of inactivity
      waitQueueTimeoutMS: 5000,       // Fail fast if connection pool is starved for >5s
      autoIndex: process.env.NODE_ENV !== 'production', // Avoid index builds on every prod pod/CronJob boot
    });

    attachConnectionListeners();

    logger.info(`MongoDB Connected: ${conn.connection.host} (${useLocal ? 'Local' : 'Cloud'})`);
    return conn;
  } catch (error) {
    logger.error(`MongoDB connection error: ${error.message}`);

    if (retryCount < MAX_RETRIES) {
      const delay = INITIAL_DELAY * Math.pow(2, retryCount); // Exponential backoff
      logger.warn(`Retrying MongoDB connection in ${delay / 1000}s... (${retryCount + 1}/${MAX_RETRIES})`);
      
      await new Promise(resolve => setTimeout(resolve, delay));
      return connectDB(retryCount + 1, poolOptions);
    }

    logger.error(`Failed to connect to MongoDB after ${MAX_RETRIES} retries`);
    
    // In production, exit after exhausting retries
    if (process.env.NODE_ENV === 'production') {
      logger.error('Exiting due to database connection failure in production');
      process.exit(1);
    }
    
    // In development, throw error but don't exit (allows for debugging)
    throw error;
  }
};

// Export connection state checker for health endpoints
export const isConnected = () => mongoose.connection.readyState === 1;

export default connectDB;
