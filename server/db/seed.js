/**
 * Seeds the SQLite database with the demo teams, services, users and
 * incidents (the same data as the M2 mock in public/js/mock/data.js).
 * Timestamps are relative to `now` and stored as ISO-8601 UTC strings
 * ending in `Z` (D2, see docs/decisions.md).
 */
import bcrypt from 'bcrypt';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { openDatabase, initSchema } from './index.js';

const MINUTE = 60_000;

const TEAMS = [
  { slug: 'payments', name: 'Payments' },
  { slug: 'identity', name: 'Identity' },
  { slug: 'platform', name: 'Platform' },
];

const SERVICES = [
  { slug: 'payments-api', name: 'Payments API', teamSlug: 'payments' },
  { slug: 'checkout-web', name: 'Checkout Web', teamSlug: 'payments' },
  { slug: 'billing-worker', name: 'Billing Worker', teamSlug: 'payments' },
  { slug: 'login-service', name: 'Login Service', teamSlug: 'identity' },
  { slug: 'user-profile-api', name: 'User Profile API', teamSlug: 'identity' },
  { slug: 'search-api', name: 'Search API', teamSlug: 'platform' },
  { slug: 'notifications-worker', name: 'Notifications Worker', teamSlug: 'platform' },
  { slug: 'cdn-edge', name: 'CDN Edge', teamSlug: 'platform' },
];

const USERS = [
  { id: 1, username: 'sara', displayName: 'Sara Ali', role: 'reporter', teamSlug: null },
  { id: 2, username: 'youssef', displayName: 'Youssef Adel', role: 'reporter', teamSlug: null },
  { id: 3, username: 'mariam', displayName: 'Mariam Fathy', role: 'reporter', teamSlug: null },
  { id: 4, username: 'omar', displayName: 'Omar Hassan', role: 'responder', teamSlug: 'payments' },
  { id: 5, username: 'nour', displayName: 'Nour Adel', role: 'responder', teamSlug: 'identity' },
  {
    id: 6,
    username: 'karim',
    displayName: 'Karim Mostafa',
    role: 'responder',
    teamSlug: 'platform',
  },
];

const RESPONDER_BY_TEAM = { payments: 4, identity: 5, platform: 6 };

/*
 * Each incident: when it was reported (minutes ago), how long before that it
 * started, and minutes after the report that it was acknowledged, mitigated
 * and resolved. Listed oldest first so incident numbers rise with time.
 */
const INCIDENTS = [
  {
    service: 'payments-api',
    severity: 'SEV2',
    title: 'Card payments declined with timeout errors',
    impact:
      'About 30% of card payments fail with a gateway timeout after 20 seconds. Customers at checkout in every region see "Payment failed" and many retry several times.',
    reporterId: 2,
    reportedAgo: 6 * 24 * 60,
    startedBefore: 12,
    ack: [8, 'Investigating. Gateway p99 latency jumped after the 09:00 deploy.'],
    mitigated: [40, 'Rolled back the gateway client to the previous release. Error rate falling.'],
    resolved: [145, 'Error rate back to baseline for an hour.'],
    resolutionSummary:
      'Rolled back the payment gateway client; the new version had a 2 s connect timeout instead of 20 s.',
    rootCause: 'Misconfigured connect timeout in payment-gateway-client 4.2.0.',
  },
  {
    service: 'user-profile-api',
    severity: 'SEV3',
    title: 'Profile photos fail to upload',
    impact:
      'Uploading a new profile photo returns an error for every user. Existing photos still display.',
    reporterId: 3,
    reportedAgo: 5 * 24 * 60,
    startedBefore: 30,
    ack: [11, 'Looking at the upload bucket permissions.'],
    resolved: [55, 'Fixed the bucket policy.'],
    resolutionSummary:
      'Restored write permission on the uploads bucket that a cleanup script had removed.',
    rootCause: 'Infrastructure cleanup script removed the bucket write policy.',
  },
  {
    service: 'login-service',
    severity: 'SEV1',
    title: 'Sign-in fails for SSO users',
    impact:
      'Every user who signs in with company SSO gets "Invalid assertion" and cannot sign in. Password users are not affected. Roughly 60% of staff use SSO.',
    reporterId: 1,
    reportedAgo: 4 * 24 * 60,
    startedBefore: 5,
    ack: [9, 'On it. The identity provider certificate may have rotated.'],
    mitigated: [30, 'Uploaded the new IdP certificate. SSO sign-ins succeeding again.'],
    resolved: [100, 'Added an alert for certificate expiry.'],
    resolutionSummary: 'Installed the rotated identity provider signing certificate.',
    rootCause: 'IdP signing certificate rotated without notice.',
  },
  {
    service: 'checkout-web',
    severity: 'SEV2',
    title: 'Checkout page fails to load on Safari',
    impact:
      'Safari users on macOS and iOS see a blank checkout page. Other browsers work. Safari is about 25% of checkout traffic.',
    reporterId: 2,
    reportedAgo: 3 * 24 * 60,
    startedBefore: 20,
    ack: [4, 'Reproduced on Safari 18. JavaScript error in the address form.'],
    mitigated: [50, 'Deployed a polyfill.'],
    resolved: [125, 'Confirmed fixed on Safari 17 and 18.'],
    resolutionSummary: 'Replaced an unsupported regular expression feature in the address form.',
    rootCause: 'Lookbehind regex not supported by older Safari versions.',
  },
  {
    service: 'search-api',
    severity: 'SEV3',
    title: 'Search index rebuild stuck at 40%',
    impact: 'New products added since this morning do not appear in search results.',
    reporterId: 3,
    reportedAgo: 2 * 24 * 60,
    startedBefore: 60,
    ack: [14, 'The rebuild worker ran out of memory.'],
    resolved: [230, 'Rebuild completed with a larger worker.'],
    resolutionSummary: 'Raised the rebuild worker memory limit and restarted the rebuild.',
    rootCause: 'Catalogue growth pushed the rebuild past its memory limit.',
  },
  {
    service: 'billing-worker',
    severity: 'SEV4',
    title: 'Invoice PDFs missing the company logo',
    impact:
      'Invoices generated today have a blank space where the logo should be. Totals are correct.',
    reporterId: 1,
    reportedAgo: 26 * 60,
    startedBefore: 120,
    ack: [30, 'Logo URL points to the old CDN path.'],
    resolved: [240, 'Updated the template.'],
    resolutionSummary: 'Pointed the invoice template at the new CDN path for the logo.',
    rootCause: null,
  },
  {
    service: 'notifications-worker',
    severity: 'SEV4',
    title: 'Password reset emails delayed by about 10 minutes',
    impact:
      'Password reset emails arrive about 10 minutes late. Users can still reset once it arrives.',
    reporterId: 3,
    reportedAgo: 9 * 60 + 5,
    startedBefore: 30,
  },
  {
    service: 'search-api',
    severity: 'SEV3',
    title: 'Search results slow, p95 latency above 3 s',
    impact:
      'Search takes 3 to 5 seconds for most queries. Results are correct but users notice the delay.',
    reporterId: 2,
    reportedAgo: 5 * 60 + 40,
    startedBefore: 15,
    ack: [14, 'Cache hit rate dropped to 10%.'],
    mitigated: [70, 'Added two cache nodes; p95 down to 900 ms. Still looking for the cause.'],
  },
  {
    service: 'payments-api',
    severity: 'SEV2',
    title: 'Payments API timeouts on card authorisation',
    impact:
      'Roughly 1 in 5 card payments at checkout time out after 30 seconds. Customers in all regions are affected and see "Payment could not be completed". Support has received 14 tickets in the last hour.',
    reporterId: 1,
    reportedAgo: 72,
    startedBefore: 10,
    ack: [6, 'Looking at it. Card processor latency is up; checking the connection pool.'],
  },
  {
    service: 'login-service',
    severity: 'SEV1',
    title: 'Login page returns 502 for all users',
    impact:
      'Every attempt to open the login page returns "502 Bad Gateway". No one can sign in to the customer site or the staff portal.',
    reporterId: 1,
    reportedAgo: 18,
    startedBefore: 3,
  },
];

/**
 * Replaces all demo data in `db` with the seed data above. Every seeded
 * account gets `password` (stored only as a bcrypt hash).
 *
 * @throws {Error} if `password` is missing or empty. There is deliberately
 *   no fallback password: the caller must supply one (see SEED_PASSWORD).
 */
export async function seedDatabase(db, { password, now = new Date(), bcryptRounds = 10 } = {}) {
  if (!password || typeof password !== 'string') {
    throw new Error(
      'seedDatabase requires a non-empty password (set SEED_PASSWORD; see .env.example).',
    );
  }
  const base = now instanceof Date ? now : new Date(now);
  // Hash before the transaction: bcrypt is async, and better-sqlite3
  // transactions are synchronous.
  const passwordHash = await bcrypt.hash(password, bcryptRounds);

  const at = (minutesAgo) => new Date(base.getTime() - minutesAgo * MINUTE).toISOString();

  const seed = db.transaction(() => {
    db.exec('DELETE FROM incident_events');
    db.exec('DELETE FROM incidents');
    db.exec('DELETE FROM users');
    db.exec('DELETE FROM services');
    db.exec('DELETE FROM teams');
    const sequenceTable = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'sqlite_sequence'")
      .get();
    if (sequenceTable) {
      db.exec(
        "DELETE FROM sqlite_sequence WHERE name IN ('incident_events', 'incidents', 'users')",
      );
    }

    const insertTeam = db.prepare('INSERT INTO teams (slug, name) VALUES (?, ?)');
    for (const team of TEAMS) {
      insertTeam.run(team.slug, team.name);
    }

    const insertService = db.prepare(
      'INSERT INTO services (slug, name, team_slug) VALUES (?, ?, ?)',
    );
    for (const service of SERVICES) {
      insertService.run(service.slug, service.name, service.teamSlug);
    }

    const insertUser = db.prepare(
      `INSERT INTO users (id, username, display_name, password_hash, role, team_slug)
       VALUES (?, ?, ?, ?, ?, ?)`,
    );
    for (const user of USERS) {
      insertUser.run(
        user.id,
        user.username,
        user.displayName,
        passwordHash,
        user.role,
        user.teamSlug,
      );
    }

    const insertIncident = db.prepare(
      `INSERT INTO incidents (
         id, service_slug, severity, title, impact, status, started_at, created_at,
         updated_at, acknowledged_at, mitigated_at, resolved_at, resolution_summary,
         root_cause, reporter_id
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    const insertEvent = db.prepare(
      `INSERT INTO incident_events (
         id, incident_id, actor_id, type, from_status, to_status, note, created_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    );

    let eventId = 0;
    INCIDENTS.forEach((spec, index) => {
      const id = index + 1;
      const service = SERVICES.find((s) => s.slug === spec.service);
      const responderId = RESPONDER_BY_TEAM[service.teamSlug];
      const createdAt = at(spec.reportedAgo);
      const after = (minutes) => at(spec.reportedAgo - minutes);

      const incident = {
        id,
        serviceSlug: spec.service,
        severity: spec.severity,
        title: spec.title,
        impact: spec.impact,
        status: 'Triggered',
        startedAt: at(spec.reportedAgo + spec.startedBefore),
        createdAt,
        updatedAt: createdAt,
        acknowledgedAt: null,
        mitigatedAt: null,
        resolvedAt: null,
        resolutionSummary: null,
        rootCause: null,
        reporterId: spec.reporterId,
      };
      // Events are collected first (so the incident's final status is known),
      // then inserted after the incident row they reference.
      const events = [
        {
          actorId: spec.reporterId,
          type: 'created',
          fromStatus: null,
          toStatus: 'Triggered',
          note: null,
          createdAt,
        },
      ];

      const steps = [
        ['Acknowledged', spec.ack, 'acknowledgedAt'],
        ['Mitigated', spec.mitigated, 'mitigatedAt'],
        ['Resolved', spec.resolved, 'resolvedAt'],
      ];
      for (const [status, step, timestampKey] of steps) {
        if (!step) continue;
        const [minutesAfter, note] = step;
        const when = after(minutesAfter);
        events.push({
          actorId: responderId,
          type: 'status_change',
          fromStatus: incident.status,
          toStatus: status,
          note,
          createdAt: when,
        });
        incident.status = status;
        incident[timestampKey] = when;
        incident.updatedAt = when;
      }
      if (incident.status === 'Resolved') {
        incident.resolutionSummary = spec.resolutionSummary;
        incident.rootCause = spec.rootCause;
      }

      insertIncident.run(
        incident.id,
        incident.serviceSlug,
        incident.severity,
        incident.title,
        incident.impact,
        incident.status,
        incident.startedAt,
        incident.createdAt,
        incident.updatedAt,
        incident.acknowledgedAt,
        incident.mitigatedAt,
        incident.resolvedAt,
        incident.resolutionSummary,
        incident.rootCause,
        incident.reporterId,
      );
      for (const event of events) {
        insertEvent.run(
          ++eventId,
          id,
          event.actorId,
          event.type,
          event.fromStatus,
          event.toStatus,
          event.note,
          event.createdAt,
        );
      }
    });
  });
  seed();

  const count = (table) => db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n;
  return {
    teams: count('teams'),
    services: count('services'),
    users: count('users'),
    incidents: count('incidents'),
    events: count('incident_events'),
  };
}

// Run as a CLI (`npm run db:reset`): seed the configured database file.
const entryPoint = process.argv[1] ? pathToFileURL(resolve(process.argv[1])).href : null;
if (entryPoint === import.meta.url) {
  await import('dotenv/config');
  const dbPath = process.env.DATABASE_PATH || './data/sre-alert-hub.db';
  const password = process.env.SEED_PASSWORD;
  if (!password) {
    console.error(
      'SEED_PASSWORD is not set. Copy .env.example to .env and set a demo password, then run npm run db:reset again.',
    );
    process.exit(1);
  }
  const db = openDatabase(dbPath);
  try {
    initSchema(db);
    const counts = await seedDatabase(db, { password });
    console.log(
      `Seeded ${dbPath}: ${counts.teams} teams, ${counts.services} services, ` +
        `${counts.users} users, ${counts.incidents} incidents, ${counts.events} events.`,
    );
  } catch (error) {
    console.error(`Seeding failed: ${error.message}`);
    process.exitCode = 1;
  } finally {
    db.close();
  }
}
