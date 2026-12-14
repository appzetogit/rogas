import http from 'http';
import mongoose from 'mongoose';
import app from './src/app.js';
import { config } from './src/config/env.js';
import { validateConfig } from './src/config/validateEnv.js';
import { connectDB, disconnectDB } from './src/config/db.js';
import { connectRedis, closeRedis } from './src/config/redis.js';
import { initSocket } from './src/config/socket.js';
import { initializeQueues, closeBullMQConnection } from './src/queues/index.js';
import { expireExpiredOffers } from './src/modules/food/admin/services/admin.service.js';
import { syncExpiredFssaiNotifications } from './src/modules/food/restaurant/services/fssaiExpiry.service.js';

import { logger } from './src/utils/logger.js';
import { initializeFirebaseRealtime } from './src/config/firebase.js';
import { ensureUploadStorage } from './src/services/upload.service.js';

const SHUTDOWN_TIMEOUT_MS = 10000;
// Local testing against a shared database: DISABLE_BACKGROUND_JOBS=true skips startup migrations/seeding and every
// scheduled job, so a dev server never migrates the DB or runs payment/settlement/reminder jobs next to production.
// Ignored in production.
const backgroundJobsOff = process.env.DISABLE_BACKGROUND_JOBS === 'true' && process.env.NODE_ENV !== 'production';
let server = null;
let expireOffersInterval = null;
let fssaiExpiryInterval = null;

const gracefulShutdown = async (signal) => {
    logger.info(`${signal} received, starting graceful shutdown`);
    if (!server) {
        process.exit(0);
        return;
    }
    server.close(async () => {
        try {
            await disconnectDB();
            await closeRedis();
            await closeBullMQConnection();
            if (expireOffersInterval) clearInterval(expireOffersInterval);
            if (fssaiExpiryInterval) clearInterval(fssaiExpiryInterval);
            logger.info('Graceful shutdown complete');
            process.exit(0);
        } catch (err) {
            logger.error(`Shutdown error: ${err.message}`);
            process.exit(1);
        }
    });
    setTimeout(() => {
        logger.error('Shutdown timeout, forcing exit');
        process.exit(1);
    }, SHUTDOWN_TIMEOUT_MS);
};

const startServer = async () => {
    try {
        validateConfig();
        initializeFirebaseRealtime();
        await ensureUploadStorage();

        // 1. Connect to Database (MongoDB)
        await connectDB();

        // 1-i18n. Sync languages + translation catalog. Failure is not fatal: the apps fall back to English.
        try {
            const { ensureSeeded } = await import('./src/modules/i18n/i18n.service.js');
            if (!backgroundJobsOff) await ensureSeeded();
        } catch (err) {
            logger.error(`[i18n] Seeding failed: ${err.message}`);
        }

        // 1-pay. Background upkeep for payments: settle payments whose webhook never arrived, deliver paid orders that failed once.
        try {
            const { startPaymentsJobs } = await import('./src/modules/payments/payments.service.js');
            if (!backgroundJobsOff) startPaymentsJobs();
        } catch (err) {
            logger.error(`[payments] Could not start upkeep jobs: ${err.message}`);
        }

        // 1-mail. Background upkeep for transactional email: retries failed sends with backoff.
        try {
            const { startEmailJobs } = await import('./src/modules/email/email.service.js');
            if (!backgroundJobsOff) startEmailJobs();
        } catch (err) {
            logger.error(`[email] Could not start upkeep jobs: ${err.message}`);
        }

        // 1-attendance. Background upkeep for driver attendance: seeds tomorrow's shifts, flags no-shows, reminds admins of unconfirmed shifts.
        try {
            const { startAttendanceJobs } = await import('./src/modules/food/delivery/services/attendance.service.js');
            if (!backgroundJobsOff) startAttendanceJobs();
        } catch (err) {
            logger.error(`[attendance] Could not start upkeep jobs: ${err.message}`);
        }

        // 1-dmb. Amendment v2 Extra background jobs (slot migration, holidays, stock, settlements, reminders, …).
        try {
            const { runAmendmentBootstrap } = await import('./src/modules/dailymealbox/platform/bootstrap.js');
            if (!backgroundJobsOff) await runAmendmentBootstrap();
            const { registerAmendmentJobs } = await import('./src/modules/dailymealbox/platform/amendmentJobs.js');
            const { startJobRunner } = await import('./src/modules/dailymealbox/platform/jobRunner.js');
            registerAmendmentJobs();
            if (!backgroundJobsOff) startJobRunner();
        } catch (err) {
            logger.error(`[jobs] Could not start DailyMealBox jobs: ${err.message}`);
        }

        // 1a. Development-only clean-up of seeded demo batches/orders. It used to run on every start and matched any order
        // priced in PLN — i.e. every real Polish order — so it is now opt-in and only matches the demo fixtures.
        if (process.env.DMB_DEV_CLEANUP === 'true' && config.nodeEnv !== 'production') {
            try {
                const db = mongoose.connection.db;
                const collectionBatchesCol = db.collection('dmb_collection_batches');
                const dailyOrdersCol = db.collection('dmb_daily_orders');
                const fakeBatches = await collectionBatchesCol.find({ $or: [{ batchId: /^BATCH-/ }, { collectionPinHash: '4901' }] }).toArray();
                const fakeOrderIds = fakeBatches.flatMap((b) => (Array.isArray(b.orderIds) ? b.orderIds : []));
                const deletedOrders = await dailyOrdersCol.deleteMany({
                    $or: [{ _id: { $in: fakeOrderIds } }, { 'deliveryAddress.street': /^Mock Street/ }, { collectionPin: '4901' }]
                });
                const deletedBatches = await collectionBatchesCol.deleteMany({ $or: [{ _id: { $in: fakeBatches.map((b) => b._id) } }, { batchId: /^BATCH-/ }, { collectionPinHash: '4901' }] });
                if (deletedOrders.deletedCount > 0 || deletedBatches.deletedCount > 0) {
                    logger.info(`[DB CLEANUP] Deleted ${deletedOrders.deletedCount} demo orders and ${deletedBatches.deletedCount} demo batches.`);
                }
            } catch (cleanupErr) {
                logger.error(`Error cleaning up demo orders/batches: ${cleanupErr.message}`);
            }
        }

        // Seed DMB Duration Plans
        try {
            const { seedDurationPlans } = await import('./src/modules/dailymealbox/subscription/subscription.service.js');
            if (!backgroundJobsOff) await seedDurationPlans();
        } catch (err) {
            logger.error(`Error seeding duration plans: ${err.message}`);
        }

        // 2. Create HTTP server from Express app
        const httpServer = http.createServer(app);

        // 3. Initialize Socket.IO with the HTTP server (Redis adapter when Redis enabled)
        await initSocket(httpServer);

        if (config.redisEnabled) {
            await connectRedis();
        }
        
        // 5a. Watchdog: Recover stuck orders from previous run
        try {
            const { recoverStuckOrders } = await import('./src/modules/food/orders/services/order.service.js');
            if (!backgroundJobsOff) await recoverStuckOrders();
        } catch (err) {
            logger.error(`Watchdog startup error: ${err.message}`);
        }

        // 5. Conditionally initialize BullMQ queues.
        // BullMQ requires Redis; skip queue bootstrap when Redis is disabled.
        if (config.bullmqEnabled && config.redisEnabled) {
            try {
                initializeQueues();
            } catch (err) {
                logger.error(`BullMQ initialization error (server continues): ${err.message}`);
            }
        } else if (config.bullmqEnabled && !config.redisEnabled) {
            logger.warn('BullMQ is enabled but Redis is disabled. Queue initialization skipped.');
        }

        // 6. Start the HTTP server
        server = httpServer.listen(config.port, config.host, () => {
            logger.info(`Server running in ${config.nodeEnv} mode on ${config.host}:${config.port}`);
            if (backgroundJobsOff) logger.warn('DISABLE_BACKGROUND_JOBS=true: scheduled jobs are not running');
            console.log(`🌐 [URL] http://localhost:${config.port}`);
        });

        const runExpire = async () => {
            try {
                await expireExpiredOffers();
            } catch (err) {
                logger.error(`Expire offers error: ${err.message}`);
            }
        };
        if (!backgroundJobsOff) runExpire();
        if (!backgroundJobsOff) expireOffersInterval = setInterval(runExpire, 5 * 60 * 1000);

        const runFssaiExpirySync = async () => {
            try {
                await syncExpiredFssaiNotifications();
            } catch (err) {
                logger.error(`FSSAI expiry sync error: ${err.message}`);
            }
        };
        if (!backgroundJobsOff) runFssaiExpirySync();
        if (!backgroundJobsOff) fssaiExpiryInterval = setInterval(runFssaiExpirySync, 60 * 60 * 1000);

        process.on('SIGINT', () => gracefulShutdown('SIGINT'));
        process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));

        // Handle server errors (like EADDRINUSE)
        server.on('error', (err) => {
            if (err.code === 'EADDRINUSE') {
                logger.error(`Port ${config.port} is already in use. Please kill the process or use a different port.`);
            } else {
                logger.error(`Server Error: ${err.message}`);
            }
            process.exit(1);
        });

        // Handle unhandled promise rejections
        process.on('unhandledRejection', (err) => {
            logger.error(`Unhandled Rejection: ${err?.message || err}`);
            if (config.nodeEnv === 'production') {
                if (server) server.close(() => process.exit(1));
                else process.exit(1);
            }
        });

        process.on('uncaughtException', (err) => {
            logger.error(`Uncaught Exception: ${err?.message || err}`);
            if (config.nodeEnv === 'production') {
                process.exit(1);
            }
        });

    } catch (error) {
        logger.error(`Error starting server: ${error.message}`);
        process.exit(1);
    }
};

startServer();

