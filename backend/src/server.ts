// inkCRM Enterprise Production Server (Reloaded v7)
import app from './app';
import { connectDB, disconnectDB } from './config/db';
import { queryPg } from './config/postgres';
import Organization from './models/Organization';
import ModuleDefinition from './models/ModuleDefinition';
import { seedDatabase } from './utils/seeder';
import { seedDemoData } from './utils/seedDemoData';
import { logger } from './utils/logger';
import dotenv from 'dotenv';
import path from 'path';

dotenv.config({ path: path.resolve(__dirname, '../.env') });
dotenv.config();

// 1. Validate Production Environment Variables
const requiredEnvVars = ['JWT_SECRET', 'JWT_REFRESH_SECRET', 'ENCRYPTION_KEY'];
const missingEnvVars = requiredEnvVars.filter(v => !process.env[v]);

if (missingEnvVars.length > 0) {
  logger.error(`FATAL STARTUP ERROR: Missing required environment variables: ${missingEnvVars.join(', ')}`);
  process.exit(1);
}

// 2. Validate face credentials decryption key length (must be 32 bytes or 32 chars)
const encryptionKey = process.env.ENCRYPTION_KEY || '';
if (encryptionKey.length < 16) {
  logger.error(`FATAL STARTUP ERROR: ENCRYPTION_KEY must be at least 16 characters for cryptographic strength.`);
  process.exit(1);
}

const PORT = process.env.PORT || 5000;

let server: any;

const startServer = async () => {
  try {
    // Connect to database
    await connectDB();

    // Auto-seed if database is empty
    const count = await Organization.countDocuments();
    if (count === 0) {
      logger.info('No organization tenants detected. Running auto-seeder...');
      await seedDatabase(false);
      await seedDemoData(false);
      logger.info('Auto-seeding and initial demo pipeline completed.');
    }

    // Ensure BankingPartner module definition has required schema fields (bank, loanType, psm)
    try {
      const bpModules = await ModuleDefinition.find({ apiPath: 'bankingpartners' });
      for (const bpMod of bpModules) {
        const hasBankField = bpMod.fields?.some((f: any) => f.name === 'bank');
        if (!hasBankField) {
          logger.info('[Migration] Updating BankingPartner module definition schema fields...');
          await ModuleDefinition.findByIdAndUpdate(bpMod._id || bpMod.id, {
            fields: [
              { name: 'bank', label: 'Bank Name', type: 'text', required: true, unique: false },
              { name: 'loanType', label: 'Loan Type', type: 'text', required: true, unique: false },
              { name: 'psm', label: 'PSM', type: 'text', required: true, unique: false },
              { name: 'partnerName', label: 'Partner Name', type: 'text', required: false, unique: false },
              { name: 'partnerCode', label: 'Partner Code', type: 'text', required: false, unique: false }
            ]
          });
          logger.info('[Migration] BankingPartner module definition schema fields updated successfully.');
        }
      }
    } catch (migErr: any) {
      logger.warn(`[Migration Warning] Could not verify BankingPartner schema: ${migErr.message}`);
    }

    // Ensure BankMaster module definition exists for all organizations
    try {
      const allOrgs = await Organization.find();
      for (const org of allOrgs) {
        const orgId = org._id || org.id;
        const existingBm = await ModuleDefinition.findOne({ organizationId: orgId, apiPath: 'bankmasters' });
        if (!existingBm) {
          logger.info(`[Migration] Creating missing BankMaster module definition for org ${orgId}...`);
          await ModuleDefinition.create({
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
          logger.info(`[Migration] BankMaster module definition created for org ${orgId}.`);
        }
      }
    } catch (bmErr: any) {
      logger.warn(`[Migration Warning] Could not verify BankMaster schema: ${bmErr.message}`);
    }

    // Ensure Lead module definition removes hardcoded Ink CRM defaultValue for source
    try {
      const leadModules = await ModuleDefinition.find({ apiPath: 'leads' });
      for (const lm of leadModules) {
        let changed = false;
        const updatedFields = (lm.fields || []).map((f: any) => {
          if (f.name === 'source' && f.defaultValue) {
            changed = true;
            const { defaultValue, ...rest } = f;
            return rest;
          }
          return f;
        });
        if (changed) {
          logger.info('[Migration] Cleaning up source defaultValue from Leads module definition...');
          await ModuleDefinition.findByIdAndUpdate(lm._id || lm.id, { fields: updatedFields });
          logger.info('[Migration] Leads module definition cleaned up successfully.');
        }
      }
    } catch (leadMigErr: any) {
      logger.warn(`[Migration Warning] Could not clean Leads source schema: ${leadMigErr.message}`);
    }

    // Start listening immediately once core schema & modules are ready so Nginx never returns 502 during background migrations
    server = app.listen(PORT, () => {
      logger.info(`=================================`);
      logger.info(` inkCRM Backend API Server Running`);
      logger.info(` Port: ${PORT}`);
      logger.info(` Mode: ${process.env.NODE_ENV || 'development'}`);
      logger.info(`=================================`);
    });

    // 3. Configure HTTP timeouts safely above Nginx defaults to eliminate premature socket closes
    server.setTimeout(60000);
    server.keepAliveTimeout = 65000;
    server.headersTimeout = 66000;

    // 4 & 5. Run guarded legacy one-time data migrations asynchronously in background (never block server boot)
    setImmediate(() => {
      void (async () => {
        try {
          const pendingStatuses = await queryPg(
            `SELECT id FROM custom_records
             WHERE lower(data->>'status') IN ('approval pending', 'approvals pending', 'approved but not disbuse', 'approved but not disbursed', 'approve but not disbuse')
             LIMIT 1`
          );
          if (pendingStatuses && pendingStatuses.length > 0) {
            await queryPg(
              `UPDATE statuses
               SET name = 'STATUS PENDING'
               WHERE LOWER(name) IN ('approval pending', 'approvals pending')`
            );
            await queryPg(
              `UPDATE statuses
               SET name = 'APPROVED'
               WHERE LOWER(name) IN ('approved but not disbuse', 'approved but not disbursed', 'approve but not disbuse')`
            );
            await queryPg(
              `UPDATE custom_records
               SET data = jsonb_set(data, '{status}', '"STATUS PENDING"')
               WHERE lower(data->>'status') IN ('approval pending', 'approvals pending')`
            );
            await queryPg(
              `UPDATE custom_records
               SET data = jsonb_set(data, '{status}', '"APPROVED"')
               WHERE lower(data->>'status') IN ('approved but not disbuse', 'approved but not disbursed', 'approve but not disbuse')`
            );
            logger.info('[Migration] Status names verified (STATUS PENDING & APPROVED).');
          }
        } catch (stMigErr: any) {
          logger.warn(`[Migration Warning] Could not migrate status names: ${stMigErr.message}`);
        }

        // Guarded lead source cleanup: excludes rows where the replacement agent is itself 'Super Admin' so this never loops on restart
        try {
          const replacementExpr = `COALESCE(
            NULLIF(NULLIF(TRIM(data->>'dialedBy'), ''), 'Super Admin'),
            NULLIF(NULLIF(TRIM(data->>'callerName'), ''), 'Super Admin'),
            NULLIF(NULLIF(TRIM(data->>'assignedTo'), ''), 'Super Admin'),
            NULLIF(NULLIF(TRIM(data->>'telecaller'), ''), 'Super Admin')
          )`;
          const pendingSources = await queryPg(
            `SELECT id FROM custom_records
             WHERE (
               lower(data->>'source') = 'super admin'
               OR data->>'source' = data->>'campaignName'
               OR data->>'source' = data->>'campaign'
               OR data->>'source' = data->>'campaign_name'
             )
             AND ${replacementExpr} IS NOT NULL
             AND ${replacementExpr} <> COALESCE(data->>'source', '')
             LIMIT 1`
          );
          if (pendingSources && pendingSources.length > 0) {
            await queryPg(
              `UPDATE custom_records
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
               AND ${replacementExpr} <> COALESCE(data->>'source', '')`
            );
            logger.info('[Migration] Lead sources permanently updated to telecaller / assigned agent names.');
          }
        } catch (srcMigErr: any) {
          logger.warn(`[Migration Warning] Could not migrate lead source names: ${srcMigErr.message}`);
        }
      })();
    });

  } catch (error: any) {
    console.error('Fatal error starting the server:', error);
    logger.error('Fatal error starting the server:', error?.stack || error?.message || error);
    process.exit(1);
  }
};

// 4. Handle Graceful Shutdown Process
const gracefulShutdown = async (signal: string) => {
  logger.info(`Received ${signal}. Starting graceful shutdown...`);
  
  if (server) {
    server.close(async () => {
      logger.info('Express server closed.');
      try {
        await disconnectDB();
        logger.info('Database connection closed cleanly.');
        process.exit(0);
      } catch (err) {
        logger.error('Error during database disconnect:', err);
        process.exit(1);
      }
    });

    // Force shutdown after 10 seconds if graceful shutdown hangs
    setTimeout(() => {
      logger.error('Forcing shutdown after timeout.');
      process.exit(1);
    }, 10000);
  } else {
    process.exit(0);
  }
};

process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
process.on('SIGINT', () => gracefulShutdown('SIGINT'));

// Prevent transient unhandled promise rejections or socket errors from crashing PM2 in production
process.on('unhandledRejection', (reason: any) => {
  logger.error('Unhandled Promise Rejection (caught globally):', reason?.stack || reason?.message || String(reason));
});

process.on('uncaughtException', (err: Error) => {
  logger.error('Uncaught Exception (caught globally):', err?.stack || err?.message || String(err));
  // Exit only on fatal port bind errors; keep serving on transient socket errors
  const code = (err as any)?.code;
  if (code === 'EADDRINUSE' || code === 'EACCES') {
    process.exit(1);
  }
});

startServer();
