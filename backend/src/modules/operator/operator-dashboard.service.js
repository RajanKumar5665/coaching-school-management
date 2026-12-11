import { getInstitutePool } from '../../database/database-manager.js';
import { withOperatorTransaction, withPoolTransaction } from '../../database/transaction.js';
import { logger } from '../../shared/logger/logger.js';
import { operatorDashboardRepository as repo } from './operator-dashboard.repository.js';

// Dedicated databases are counted in the background with bounded concurrency and cached per institute, so
// the dashboard never waits on every database: it waits at most DEADLINE_MS for databases it has never seen,
// then shows what it has and marks the rest as "checking" (their counts arrive on a later load).
const DEDICATED_CONCURRENCY = 4;
const DEDICATED_TIMEOUT_MS = 5000;
const DEADLINE_MS = 3000;
const HEALTHY_TTL_MS = 5 * 60 * 1000;
const UNHEALTHY_TTL_MS = 60 * 1000;

const cache = new Map(); // instituteId -> { at, healthy, counts, growth }
const inflight = new Map(); // instituteId -> Promise
let running = 0;
const queue = [];

const limited = (fn) =>
  new Promise((resolve, reject) => {
    const start = () => {
      running += 1;
      fn()
        .then(resolve, reject)
        .finally(() => {
          running -= 1;
          queue.shift()?.();
        });
    };
    if (running < DEDICATED_CONCURRENCY) start();
    else queue.push(start);
  });

const withTimeout = (promise, ms) =>
  Promise.race([promise, new Promise((_, reject) => setTimeout(() => reject(new Error('timed out')), ms).unref?.())]);

const isFresh = (entry) => entry && Date.now() - entry.at < (entry.healthy ? HEALTHY_TTL_MS : UNHEALTHY_TTL_MS);

const refreshDedicated = (route, actor) => {
  const id = route.institute_id;
  if (inflight.has(id)) return inflight.get(id);
  const task = limited(async () => {
    try {
      const pool = await getInstitutePool(id);
      const result = await withTimeout(
        withPoolTransaction(pool, { actor }, async () => ({
          counts: await repo.tenantCounts([id]),
          growth: await repo.branchGrowth([id]),
        })),
        DEDICATED_TIMEOUT_MS,
      );
      cache.set(id, { at: Date.now(), healthy: true, ...result });
    } catch (err) {
      logger.warn('Dedicated database did not answer the dashboard query', { instituteId: id, code: err?.code });
      cache.set(id, { at: Date.now(), healthy: false });
    }
  }).finally(() => inflight.delete(id));
  inflight.set(id, task);
  return task;
};

/** Test hook: forget cached dedicated counts. */
export const clearDashboardCache = () => cache.clear();

const mergeGrowth = (months, lists) => {
  const totals = new Map(months.map((m) => [m, 0]));
  for (const list of lists)
    for (const row of list) if (totals.has(row.month)) totals.set(row.month, totals.get(row.month) + row.count);
  return months.map((month) => ({ month, count: totals.get(month) }));
};

/**
 * Tenant-side counts: one query on the main database for SHARED institutes, one per ACTIVE dedicated database.
 * A dedicated database that does not answer is reported as unreachable instead of failing the dashboard.
 */
const tenantAggregates = async (routes, actor) => {
  const shared = routes.filter((r) => r.mode === 'SHARED').map((r) => r.institute_id);
  const dedicated = routes.filter((r) => r.mode === 'DEDICATED' && r.status === 'ACTIVE');

  const sharedResult = await withOperatorTransaction(
    async () => ({ counts: await repo.tenantCounts(shared), growth: await repo.branchGrowth(shared) }),
    { actor, reason: 'vendor dashboard shared tenant counts' },
  );

  // Stale databases refresh in the background (the cached value is shown meanwhile). The response only waits,
  // up to DEADLINE_MS, for databases never seen before whose check this request started.
  const firstLook = [];
  for (const route of dedicated) {
    const entry = cache.get(route.institute_id);
    if (isFresh(entry)) continue;
    const alreadyRunning = inflight.has(route.institute_id);
    const task = refreshDedicated(route, actor);
    if (!entry && !alreadyRunning) firstLook.push(task);
  }
  if (firstLook.length) {
    await Promise.race([Promise.all(firstLook), new Promise((resolve) => setTimeout(resolve, DEADLINE_MS).unref?.())]);
  }
  // A stale cached value is still shown while its refresh runs; a database never seen yet is "checking".
  const dedicatedResults = dedicated.map((route) => {
    const entry = cache.get(route.institute_id);
    return entry ? { route, ...entry } : { route, healthy: null };
  });

  const reachable = [sharedResult, ...dedicatedResults.filter((r) => r.healthy)];
  const sum = (key) => reachable.reduce((total, r) => total + (r.counts?.[key] ?? 0), 0);
  return {
    branches: sum('branches'),
    activeBranches: sum('active_branches'),
    students: sum('students'),
    growthLists: reachable.map((r) => r.growth),
    dedicated: dedicatedResults.map((r) => ({
      instituteId: r.route.institute_id,
      code: r.route.code,
      name: r.route.name,
      healthy: r.healthy,
      branches: r.counts?.branches ?? null,
      students: r.counts?.students ?? null,
    })),
  };
};

/** Everything the vendor dashboard shows, in one response. */
export const getVendorDashboard = async ({ actorId }) => {
  const actor = `operator:${actorId}`;
  const central = await withOperatorTransaction(
    async () => ({
      institutes: await repo.instituteStats(),
      growth: await repo.instituteGrowth(),
      subscriptions: await repo.subscriptionStats(),
      revenue: await repo.revenue(),
      revenueTrend: await repo.revenueTrend(),
      modules: await repo.moduleUsage(),
      staff: await repo.staffCount(),
      awaiting: await repo.awaitingActivation(),
      routes: await repo.databaseRoutes(),
      recent: await repo.recentInstitutes(),
      lapsed: await repo.lapsedSubscriptions(),
      activity: await repo.recentVendorActivity(),
    }),
    { actor, reason: 'view vendor dashboard' },
  );
  const tenant = await tenantAggregates(central.routes, actor);
  const months = central.growth.map((g) => g.month);
  const subscriptionCount = (status) => central.subscriptions.find((s) => s.status === status)?.count ?? 0;

  const unhealthyDatabases = [
    ...central.routes.filter((r) => r.status !== 'ACTIVE').map((r) => ({ ...r, reason: `Database ${r.status}` })),
    ...tenant.dedicated
      .filter((d) => d.healthy === false)
      .map((d) => ({ institute_id: d.instituteId, code: d.code, name: d.name, reason: 'Database unreachable' })),
  ];
  const attention = [
    ...unhealthyDatabases.map((r) => ({ instituteId: r.institute_id, code: r.code, name: r.name, reason: r.reason })),
    ...central.lapsed.map((s) => ({
      instituteId: s.institute_id,
      code: s.code,
      name: s.name,
      reason: `Subscription ${s.status.replace('_', ' ').toLowerCase()}`,
    })),
    ...central.awaiting
      .filter((a) => Date.now() - new Date(a.invited_at).getTime() > 7 * 24 * 3600 * 1000)
      .map((a) => ({ instituteId: a.id, code: a.code, name: a.name, reason: 'Owner has not activated for 7+ days' })),
  ].slice(0, 15);

  return {
    metrics: {
      totalInstitutes: central.institutes.total,
      activeInstitutes: central.institutes.active,
      suspendedInstitutes: central.institutes.suspended,
      provisioningInstitutes: central.institutes.provisioning,
      awaitingActivation: central.awaiting.length,
      totalBranches: tenant.branches,
      activeBranches: tenant.activeBranches,
      totalStudents: tenant.students,
      totalStaff: central.staff.count,
      activeSubscriptions: subscriptionCount('ACTIVE'),
      trialSubscriptions: subscriptionCount('TRIAL'),
      graceSubscriptions: subscriptionCount('GRACE_PERIOD'),
      expiredSubscriptions: subscriptionCount('EXPIRED'),
      mrrPaise: central.revenue.mrr_paise,
      pendingPaymentOrders: central.revenue.pending_orders,
      pendingPaymentPaise: central.revenue.pending_paise,
      enabledModules: central.modules.reduce((total, m) => total + m.enabled, 0),
    },
    charts: {
      instituteGrowth: central.growth,
      instituteTypes: [
        { label: 'School', value: central.institutes.schools },
        { label: 'Coaching', value: central.institutes.coaching },
      ],
      subscriptions: central.subscriptions.map((s) => ({ label: s.status, value: s.count })),
      revenue: central.revenueTrend.map((r) => ({ month: r.month, amountPaise: r.amount_paise })),
      branchGrowth: mergeGrowth(months, tenant.growthLists),
      moduleUsage: central.modules.map((m) => ({
        code: m.code,
        label: m.name,
        value: m.enabled,
        state: m.catalog_state,
      })),
      activation: [
        { label: 'Active', value: central.institutes.active },
        { label: 'Awaiting owner', value: central.awaiting.length },
        { label: 'Provisioning', value: central.institutes.provisioning },
        { label: 'Suspended', value: central.institutes.suspended },
      ],
    },
    databases: {
      shared: central.routes.filter((r) => r.mode === 'SHARED').length,
      dedicated: tenant.dedicated,
      unhealthy: unhealthyDatabases.length,
      checking: tenant.dedicated.filter((d) => d.healthy === null).length,
    },
    tables: {
      recentInstitutes: central.recent,
      attention,
      lapsedSubscriptions: central.lapsed,
      awaitingActivation: central.awaiting,
      recentActivity: central.activity,
    },
  };
};
