export const navigation = {
  overview: {
    title: 'Dashboard',
    group: 'Overview',
    path: '/dashboard',
    subtitle: 'Institutes, revenue, usage and platform health at a glance.',
  },
  institutes: {
    title: 'Institutes',
    group: 'Organizations',
    subtitle: 'Provision and manage schools and coaching centres.',
    columns: {
      name: 'Institute',
      code: 'Code',
      type: 'Type',
      status: 'Status',
      createdAt: 'Created',
    },
  },
  domains: {
    title: 'Domains',
    group: 'Organizations',
    subtitle: 'Manage institute hostnames and DNS verification.',
    columns: {
      domain: 'Hostname',
      type: 'Type',
      verificationStatus: 'Verification',
      sslStatus: 'SSL',
      status: 'Status',
    },
  },
  subscriptions: {
    title: 'Subscriptions',
    group: 'Subscriptions',
    subtitle: 'Manage subscriptions, renewals and payments.',
    columns: {
      instituteName: 'Institute',
      planName: 'Plan',
      status: 'Status',
      endsAt: 'Ends',
    },
  },
  plans: {
    title: 'Plans',
    group: 'Subscriptions',
    path: '/subscriptions/plans',
    subtitle: 'Manage plan pricing and usage limits.',
    columns: {
      name: 'Plan',
      monthlyPricePaise: 'Monthly price',
      studentLimit: 'Students',
      teacherLimit: 'Teachers',
      isActive: 'Active',
    },
  },
  'support-tickets': {
    title: 'Support',
    group: 'Monitoring',
    subtitle: 'Review and resolve institute support requests.',
    columns: {
      subject: 'Subject',
      instituteName: 'Institute',
      priority: 'Priority',
      status: 'Status',
      createdAt: 'Opened',
    },
  },
  announcements: {
    title: 'Announcements',
    group: 'Platform configuration',
    subtitle: 'Publish updates for schools and coaching centres.',
    columns: {
      title: 'Title',
      targetScope: 'Audience',
      isPublished: 'Published',
      createdAt: 'Created',
    },
  },
  'audit-logs': {
    title: 'Audit log',
    group: 'Monitoring',
    subtitle: 'Review administrative activity across institutes.',
    columns: {
      action: 'Action',
      institute_name: 'Institute',
      resource_type: 'Resource',
      created_at: 'Time',
    },
  },
  settings: {
    title: 'Settings',
    group: 'Settings',
    subtitle: 'Manage platform configuration.',
    columns: {
      key: 'Setting',
      value: 'Value',
      updated_at: 'Updated',
    },
  },
};

export const field = (name, label, type = 'text', options) => ({ name, label, type, options });
const select = (name, label, options) => field(name, label, 'select', options);
const types = ['SCHOOL', 'COACHING'];
const template = select('websiteTemplate', 'Website template', [
  'classic-school',
  'modern-coaching',
  'minimal-academy',
]);
const planFields = [
  field('name', 'Plan name'),
  field('monthlyPricePaise', 'Monthly price (paise)', 'number'),
  field('studentLimit', 'Student limit', 'number'),
  field('teacherLimit', 'Teacher limit', 'number'),
  field('storageLimitMb', 'Storage limit (MB)', 'number'),
  field('notificationCredits', 'Notification credits', 'number'),
  field('customDomainAllowed', 'Allow custom domains', 'checkbox'),
  field('isActive', 'Active', 'checkbox'),
];
const announcementFields = [
  field('title', 'Title'),
  field('body', 'Message', 'textarea'),
  select('targetScope', 'Audience', ['ALL', ...types]),
  field('isPublished', 'Publish', 'checkbox'),
];
const settingFields = [field('key', 'Key'), field('value', 'JSON value', 'json')];

export function createAction(page, institutes, plans) {
  switch (page) {
    case 'institutes':
      return {
        label: 'Create institute',
        path: '/institutes',
        steps: [
          [
            field('name', 'Institute name'),
            select('type', 'Institute type', types),
            field('address', 'Address', 'textarea'),
          ],
          [
            field('ownerName', 'Owner name'),
            field('ownerEmail', 'Email', 'email'),
            field('ownerMobile', 'Mobile number', 'tel'),
          ],
          [
            select('subscriptionPlanId', 'Plan', plans),
            field('subdomain', 'Subdomain'),
            template,
            field('isTrial', 'Start a trial', 'checkbox'),
          ],
          [
            select('databaseMode', 'Database', ['SHARED', 'DEDICATED']),
            {
              ...field('connectionUrl', 'Dedicated database URL (write-only, verified before use)', 'password'),
              optional: true,
            },
          ],
        ],
        stepTitles: ['Institute details', 'Owner account', 'Plan and website', 'Database'],
        defaults: { websiteTemplate: 'classic-school', databaseMode: 'SHARED' },
        // One key per wizard: a retried submit returns the same institute instead of a duplicate.
        idempotencyKey: crypto.randomUUID(),
        // The URL never goes to /institutes: verify it first, then send only the one-time reference.
        async prepare(body, client) {
          const { connectionUrl, ...rest } = body;
          if (rest.databaseMode !== 'DEDICATED') return { ...rest, idempotencyKey: this.idempotencyKey };
          if (!connectionUrl) throw new Error('Enter the connection URL of the prepared dedicated database.');
          const { data } = await client.call('/database-connections/verify', {
            method: 'POST',
            body: { connectionString: connectionUrl, purpose: 'ATTACH' },
          });
          return { ...rest, verificationToken: data.verificationToken, idempotencyKey: this.idempotencyKey };
        },
      };
    case 'domains':
      return {
        label: 'Add domain',
        fields: [select('instituteId', 'Institute', institutes), field('domain', 'Hostname')],
        path: ({ instituteId }) => '/domains/institutes/' + instituteId,
        omit: ['instituteId'],
      };
    case 'plans':
      return {
        label: 'Create plan',
        path: '/subscriptions/plans',
        fields: [field('code', 'Code'), ...planFields],
        defaults: { isActive: true, notificationCredits: 1000 },
      };
    case 'announcements':
      return { label: 'New announcement', path: '/announcements', fields: announcementFields };
    case 'settings':
      return {
        label: 'Set value',
        method: 'PUT',
        path: ({ key }) => '/settings/' + encodeURIComponent(key),
        fields: settingFields,
        omit: ['key'],
        defaults: { value: {} },
      };
    default:
      return null;
  }
}

export function rowActions(page, row, plans) {
  const { id, version } = row;
  switch (page) {
    case 'institutes': {
      const path = '/institutes/' + id;
      const active = row.status === 'ACTIVE';
      return [
        { label: 'Setup checklist', checklist: path + '/onboarding' },
        { label: 'Branches', branches: path },
        { label: 'Modules', modules: path + '/modules' },
        { label: 'Integrations', integrations: path },
        { label: 'Database', database: path },
        { label: 'Registration QR', details: path },
        { label: 'Add domain', path: '/domains/institutes/' + id, fields: [field('domain', 'Hostname')] },
        {
          label: 'Edit',
          path,
          method: 'PATCH',
          fields: [field('name', 'Name'), field('address', 'Address', 'textarea')],
          defaults: row,
          body: { version },
        },
        { label: active ? 'Suspend' : 'Activate', path: path + (active ? '/suspend' : '/activate'), body: { version } },
      ];
    }
    case 'domains':
      return [
        ...(row.type === 'CUSTOM' ? [{ label: 'Verify DNS', path: '/domains/' + id + '/verify' }] : []),
        {
          label: 'Edit status',
          path: '/domains/' + id,
          method: 'PATCH',
          defaults: row,
          fields: [
            select('status', 'Status', ['ACTIVE', 'SUSPENDED']),
            select('sslStatus', 'SSL', ['PENDING', 'ACTIVE', 'FAILED']),
          ],
        },
      ];
    case 'subscriptions':
      return [
        {
          label: 'Change plan',
          path: '/subscriptions/' + id + '/plan',
          method: 'PATCH',
          fields: [select('planId', 'Plan', plans)],
          defaults: row,
          body: { version },
        },
        {
          label: 'Renew',
          path: '/subscriptions/' + id + '/renew',
          fields: [field('durationDays', 'Duration (days)', 'number')],
          defaults: { durationDays: 30 },
          body: { version },
        },
        { label: 'Plan usage', usage: '/subscriptions/institutes/' + row.instituteId + '/usage' },
        { label: 'Invoice history', history: '/subscriptions/institutes/' + row.instituteId + '/payments' },
        {
          label: 'Billing orders',
          history: '/subscriptions/institutes/' + row.instituteId + '/billing-orders',
          columns: 'orders',
        },
        {
          label: 'Record payment',
          path: '/subscriptions/institutes/' + row.instituteId + '/payments',
          fields: [field('amountPaise', 'Amount (paise)', 'number')],
          body: { subscriptionId: id, provider: 'MANUAL' },
        },
      ];
    case 'plans':
      return [
        { label: 'Edit', path: '/subscriptions/plans/' + id, method: 'PATCH', fields: planFields, defaults: row },
      ];
    case 'support-tickets':
      return [
        {
          label: 'Update',
          path: '/support-tickets/' + id,
          method: 'PATCH',
          body: { version },
          defaults: row,
          description: row.description,
          fields: [
            select('status', 'Status', ['OPEN', 'IN_PROGRESS', 'RESOLVED', 'CLOSED']),
            field('resolutionNote', 'Resolution note', 'textarea'),
          ],
        },
      ];
    case 'announcements':
      return [
        {
          label: 'Edit',
          path: '/announcements/' + id,
          method: 'PATCH',
          fields: announcementFields,
          defaults: row,
          body: { version },
        },
      ];
    case 'settings':
      return [{ ...createAction(page), label: 'Edit', defaults: row }];
    default:
      return [];
  }
}

// Sidebar sections, in order; each page names its group.
export const navigationGroups = [
  'Overview',
  'Organizations',
  'Subscriptions',
  'Platform configuration',
  'Monitoring',
  'Settings',
];
