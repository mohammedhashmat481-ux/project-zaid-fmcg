"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
// inkCRM Enterprise Production Server (Reloaded v7)
const app_1 = __importDefault(require("./app"));
const db_1 = require("./config/db");
const postgres_1 = require("./config/postgres");
const Organization_1 = __importDefault(require("./models/Organization"));
const ModuleDefinition_1 = __importDefault(require("./models/ModuleDefinition"));
const seeder_1 = require("./utils/seeder");
const seedDemoData_1 = require("./utils/seedDemoData");
const logger_1 = require("./utils/logger");
const dotenv_1 = __importDefault(require("dotenv"));
const path_1 = __importDefault(require("path"));
dotenv_1.default.config({ path: path_1.default.resolve(__dirname, '../.env') });
dotenv_1.default.config();
// 1. Validate Production Environment Variables
const requiredEnvVars = ['JWT_SECRET', 'JWT_REFRESH_SECRET', 'ENCRYPTION_KEY'];
const missingEnvVars = requiredEnvVars.filter(v => !process.env[v]);
if (missingEnvVars.length > 0) {
    logger_1.logger.error(`FATAL STARTUP ERROR: Missing required environment variables: ${missingEnvVars.join(', ')}`);
    process.exit(1);
}
// 2. Validate face credentials decryption key length (must be 32 bytes or 32 chars)
const encryptionKey = process.env.ENCRYPTION_KEY || '';
if (encryptionKey.length < 16) {
    logger_1.logger.error(`FATAL STARTUP ERROR: ENCRYPTION_KEY must be at least 16 characters for cryptographic strength.`);
    process.exit(1);
}
const PORT = process.env.PORT || 5000;
let server;
const startServer = async () => {
    try {
        // Connect to database
        await (0, db_1.connectDB)();
        // Auto-seed if database is empty
        const count = await Organization_1.default.countDocuments();
        if (count === 0) {
            logger_1.logger.info('No organization tenants detected. Running auto-seeder...');
            await (0, seeder_1.seedDatabase)(false);
            await (0, seedDemoData_1.seedDemoData)(false);
            logger_1.logger.info('Auto-seeding and initial demo pipeline completed.');
        }
        // Ensure BankingPartner module definition has required schema fields (bank, loanType, psm)
        try {
            const bpModules = await ModuleDefinition_1.default.find({ apiPath: 'bankingpartners' });
            for (const bpMod of bpModules) {
                const hasBankField = bpMod.fields?.some((f) => f.name === 'bank');
                if (!hasBankField) {
                    logger_1.logger.info('[Migration] Updating BankingPartner module definition schema fields...');
                    await ModuleDefinition_1.default.findByIdAndUpdate(bpMod._id || bpMod.id, {
                        fields: [
                            { name: 'bank', label: 'Bank Name', type: 'text', required: true, unique: false },
                            { name: 'loanType', label: 'Loan Type', type: 'text', required: true, unique: false },
                            { name: 'psm', label: 'PSM', type: 'text', required: true, unique: false },
                            { name: 'partnerName', label: 'Partner Name', type: 'text', required: false, unique: false },
                            { name: 'partnerCode', label: 'Partner Code', type: 'text', required: false, unique: false }
                        ]
                    });
                    logger_1.logger.info('[Migration] BankingPartner module definition schema fields updated successfully.');
                }
            }
        }
        catch (migErr) {
            logger_1.logger.warn(`[Migration Warning] Could not verify BankingPartner schema: ${migErr.message}`);
        }
        // Ensure BankMaster module definition exists for all organizations
        try {
            const allOrgs = await Organization_1.default.find();
            for (const org of allOrgs) {
                const orgId = org._id || org.id;
                const existingBm = await ModuleDefinition_1.default.findOne({ organizationId: orgId, apiPath: 'bankmasters' });
                if (!existingBm) {
                    logger_1.logger.info(`[Migration] Creating missing BankMaster module definition for org ${orgId}...`);
                    await ModuleDefinition_1.default.create({
                        organizationId: orgId,
                        name: 'BankMaster',
                        singularLabel: 'Bank Master',
                        pluralLabel: 'Bank Masters',
                        apiPath: 'bankmasters',
                        icon: 'Landmark',
                        isSystem: true,
                        fields: [
                            { name: 'bankName', label: 'Bank Name', type: 'text', required: true, unique: true },
                            { name: 'code', label: 'Bank Code', type: 'text', required: false, unique: false }
                        ]
                    });
                    logger_1.logger.info(`[Migration] BankMaster module definition created for org ${orgId}.`);
                }
            }
        }
        catch (bmErr) {
            logger_1.logger.warn(`[Migration Warning] Could not verify BankMaster schema: ${bmErr.message}`);
        }
        // Ensure Lead module definition removes hardcoded Ink CRM defaultValue for source
        try {
            const leadModules = await ModuleDefinition_1.default.find({ apiPath: 'leads' });
            for (const lm of leadModules) {
                let changed = false;
                const updatedFields = (lm.fields || []).map((f) => {
                    if (f.name === 'source' && f.defaultValue) {
                        changed = true;
                        const { defaultValue, ...rest } = f;
                        return rest;
                    }
                    return f;
                });
                if (changed) {
                    logger_1.logger.info('[Migration] Cleaning up source defaultValue from Leads module definition...');
                    await ModuleDefinition_1.default.findByIdAndUpdate(lm._id || lm.id, { fields: updatedFields });
                    logger_1.logger.info('[Migration] Leads module definition cleaned up successfully.');
                }
            }
        }
        catch (leadMigErr) {
            logger_1.logger.warn(`[Migration Warning] Could not clean Leads source schema: ${leadMigErr.message}`);
        }
        // Start listening immediately once core schema & modules are ready so Nginx never returns 502 during background migrations
        server = app_1.default.listen(PORT, () => {
            logger_1.logger.info(`=================================`);
            logger_1.logger.info(` inkCRM Backend API Server Running`);
            logger_1.logger.info(` Port: ${PORT}`);
            logger_1.logger.info(` Mode: ${process.env.NODE_ENV || 'development'}`);
            logger_1.logger.info(`=================================`);
        });
        // 3. Configure HTTP timeouts safely above Nginx defaults to eliminate premature socket closes
        server.setTimeout(60000);
        server.keepAliveTimeout = 65000;
        server.headersTimeout = 66000;
        // 4 & 5. Run guarded legacy one-time data migrations asynchronously in background (never block server boot)
        setImmediate(() => {
            void (async () => {
                try {
                    const pendingStatuses = await (0, postgres_1.queryPg)(`SELECT id FROM custom_records
             WHERE lower(data->>'status') IN ('approval pending', 'approvals pending', 'approved but not disbuse', 'approved but not disbursed', 'approve but not disbuse')
             LIMIT 1`);
                    if (pendingStatuses && pendingStatuses.length > 0) {
                        await (0, postgres_1.queryPg)(`UPDATE statuses
               SET name = 'STATUS PENDING'
               WHERE LOWER(name) IN ('approval pending', 'approvals pending')`);
                        await (0, postgres_1.queryPg)(`UPDATE statuses
               SET name = 'APPROVED'
               WHERE LOWER(name) IN ('approved but not disbuse', 'approved but not disbursed', 'approve but not disbuse')`);
                        await (0, postgres_1.queryPg)(`UPDATE custom_records
               SET data = jsonb_set(data, '{status}', '"STATUS PENDING"')
               WHERE lower(data->>'status') IN ('approval pending', 'approvals pending')`);
                        await (0, postgres_1.queryPg)(`UPDATE custom_records
               SET data = jsonb_set(data, '{status}', '"APPROVED"')
               WHERE lower(data->>'status') IN ('approved but not disbuse', 'approved but not disbursed', 'approve but not disbuse')`);
                        logger_1.logger.info('[Migration] Status names verified (STATUS PENDING & APPROVED).');
                    }
                }
                catch (stMigErr) {
                    logger_1.logger.warn(`[Migration Warning] Could not migrate status names: ${stMigErr.message}`);
                }
                // Guarded lead source cleanup: excludes rows where the replacement agent is itself 'Super Admin' so this never loops on restart
                try {
                    const replacementExpr = `COALESCE(
            NULLIF(NULLIF(TRIM(data->>'dialedBy'), ''), 'Super Admin'),
            NULLIF(NULLIF(TRIM(data->>'callerName'), ''), 'Super Admin'),
            NULLIF(NULLIF(TRIM(data->>'assignedTo'), ''), 'Super Admin'),
            NULLIF(NULLIF(TRIM(data->>'telecaller'), ''), 'Super Admin')
          )`;
                    const pendingSources = await (0, postgres_1.queryPg)(`SELECT id FROM custom_records
             WHERE (
               lower(data->>'source') = 'super admin'
               OR data->>'source' = data->>'campaignName'
               OR data->>'source' = data->>'campaign'
               OR data->>'source' = data->>'campaign_name'
             )
             AND ${replacementExpr} IS NOT NULL
             AND ${replacementExpr} <> COALESCE(data->>'source', '')
             LIMIT 1`);
                    if (pendingSources && pendingSources.length > 0) {
                        await (0, postgres_1.queryPg)(`UPDATE custom_records
               SET data = data || jsonb_build_object(
                 'source', ${replacementExpr},
                 'creatorName', ${replacementExpr},
                 'createdByName', ${replacementExpr}
               )
               WHERE (
                 lower(data->>'source') = 'super admin'
                 OR data->>'source' = data->>'campaignName'
                 OR data->>'source' = data->>'campaign'
                 OR data->>'source' = data->>'campaign_name'
               )
               AND ${replacementExpr} IS NOT NULL
               AND ${replacementExpr} <> COALESCE(data->>'source', '')`);
                        logger_1.logger.info('[Migration] Lead sources permanently updated to telecaller / assigned agent names.');
                    }
                }
                catch (srcMigErr) {
                    logger_1.logger.warn(`[Migration Warning] Could not migrate lead source names: ${srcMigErr.message}`);
                }
            })();
        });
    }
    catch (error) {
        console.error('Fatal error starting the server:', error);
        logger_1.logger.error('Fatal error starting the server:', error?.stack || error?.message || error);
        process.exit(1);
    }
};
// 4. Handle Graceful Shutdown Process
const gracefulShutdown = async (signal) => {
    logger_1.logger.info(`Received ${signal}. Starting graceful shutdown...`);
    if (server) {
        server.close(async () => {
            logger_1.logger.info('Express server closed.');
            try {
                await (0, db_1.disconnectDB)();
                logger_1.logger.info('Database connection closed cleanly.');
                process.exit(0);
            }
            catch (err) {
                logger_1.logger.error('Error during database disconnect:', err);
                process.exit(1);
            }
        });
        // Force shutdown after 10 seconds if graceful shutdown hangs
        setTimeout(() => {
            logger_1.logger.error('Forcing shutdown after timeout.');
            process.exit(1);
        }, 10000);
    }
    else {
        process.exit(0);
    }
};
process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
process.on('SIGINT', () => gracefulShutdown('SIGINT'));
// Prevent transient unhandled promise rejections or socket errors from crashing PM2 in production
process.on('unhandledRejection', (reason) => {
    logger_1.logger.error('Unhandled Promise Rejection (caught globally):', reason?.stack || reason?.message || String(reason));
});
process.on('uncaughtException', (err) => {
    logger_1.logger.error('Uncaught Exception (caught globally):', err?.stack || err?.message || String(err));
    // Exit only on fatal port bind errors; keep serving on transient socket errors
    const code = err?.code;
    if (code === 'EADDRINUSE' || code === 'EACCES') {
        process.exit(1);
    }
});
startServer();
