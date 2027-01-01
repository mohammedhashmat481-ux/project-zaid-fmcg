# NovaLeadNexa / inkCRM — Phase 1.2 Rollback Plan

> [!CAUTION]
> **REFERENCE PLAN FOR FUTURE DEPLOYMENT ONLY — DO NOT EXECUTE NOW.**  
> Phase 1 / 1.1 introduces **ZERO database schema changes and ZERO destructive data mutations**, so rollback is fast (`< 60 seconds`), clean, and preserves 100% of customer data written before and after deployment.

---

## 1. Rollback Triggers

Initiate immediate rollback if ANY of the following occurs after deployment:
1. `inkcrm-backend` fails to reach `"status":"READY"` with `"databaseEngine":"postgresql"` within 15 seconds of restart.
2. Legitimate Main Admin or Telecaller logins fail unexpectedly (e.g., missing `JWT_SECRET` in `.env`).
3. Critical CRM workflows (Dashboard, Leads, My Campaign, Document Download, Reports) return recurring `500` errors or unintended `403` errors for legitimately authorized roles.
4. Unexpected PM2 restart loop or CPU/RAM anomaly caused by the release.

---

## 2. Fast Application-Only Rollback Procedure (Zero Data Loss, `< 60s`)

Because Phase 1 & 1.1 do not alter any PostgreSQL tables, indexes, or data:

```bash
# 1. Roll back Git working tree to the exact pre-Phase-1 baseline commit (961d3dd)
cd /home/deploy/project-zaid-fmcg && \
git fetch origin && \
git reset --hard 961d3dd && \

# 2. Rebuild backend & frontend cleanly from the rolled-back baseline
cd /home/deploy/project-zaid-fmcg/backend && npm run build && \
cd /home/deploy/project-zaid-fmcg/frontend && npm run build && \

# 3. Restart ONLY inkcrm-backend (never touches other VPS apps or PostgreSQL data)
pm2 restart inkcrm-backend --update-env && \
sleep 3 && \

# 4. Verify health & PM2 stability
curl -fsS http://127.0.0.1:5000/ready && echo "" && \
pm2 list
```

### Post-Rollback Notes
- **Zero CRM data lost:** Any leads, activities, call dispositions, or documents created during the brief deployment window remain 100% intact in `appdb`.
- **Other VPS projects unaffected:** Only `/home/deploy/project-zaid-fmcg` and PM2 process `inkcrm-backend` are touched.

---

## 3. Database Rollback Procedure (Only If Ever Needed — Not Expected for Phase 1)

Phase 1 performs **no SQL migrations**. If an emergency database restore were ever required, follow Section 5 of [`docs/POSTGRESQL_BACKUP_AND_RESTORE_RUNBOOK.md`](file:///d:/project%20zaid/inkcrm%20bank/docs/POSTGRESQL_BACKUP_AND_RESTORE_RUNBOOK.md):
1. `pm2 stop inkcrm-backend`
2. Restore verified `novaleadnexa_appdb_*.sql.gz` into `appdb_restored` (`-v ON_ERROR_STOP=1`)
3. Reassign ownership to `appuser`
4. Atomically swap `appdb -> appdb_pre_restore` and `appdb_restored -> appdb`
5. `pm2 start inkcrm-backend` and verify `/ready`
6. Drop `appdb_pre_restore` once verified healthy
