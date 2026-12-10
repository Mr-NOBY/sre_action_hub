/**
 * Demo data for the M2 mock backend. Timestamps are relative to `now`, so
 * "open for" times look realistic whenever the demo runs. In M3 the same
 * teams, services, people and incidents come from server/db/seed.js.
 */

const MINUTE = 60_000;

export const MOCK_PASSWORD = 'demo';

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

/** Builds a fresh mock database with timestamps relative to `now`. */
export function createSeed(now) {
  const at = (minutesAgo) => new Date(now.getTime() - minutesAgo * MINUTE).toISOString();
  const incidents = [];
  const events = [];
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
    events.push({
      id: ++eventId,
      incidentId: id,
      actorId: spec.reporterId,
      type: 'created',
      fromStatus: null,
      toStatus: 'Triggered',
      note: null,
      createdAt,
    });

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
        id: ++eventId,
        incidentId: id,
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
    incidents.push(incident);
  });

  return {
    teams: TEAMS,
    services: SERVICES,
    users: USERS,
    incidents,
    events,
    nextIncidentId: incidents.length + 1,
    nextEventId: eventId + 1,
  };
}
