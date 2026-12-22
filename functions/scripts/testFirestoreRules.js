/**
 * Tests proposed Firestore rules with the Firebase Rules API.
 * Does not deploy rules.
 */
const fs = require('fs');
const path = require('path');
const os = require('os');

function loadAccessToken() {
  const configPath = path.join(os.homedir(), '.config/configstore/firebase-tools.json');
  const cfg = JSON.parse(fs.readFileSync(configPath, 'utf8'));
  return cfg.tokens && cfg.tokens.access_token;
}

function auth(uid, extras = {}) {
  return {uid, token: {email: extras.email || `${uid}@example.com`, email_verified: extras.email_verified !== false}};
}

async function main() {
  const rules = fs.readFileSync(path.join(__dirname, '../../firestore.rules'), 'utf8');
  const token = loadAccessToken();
  if (!token) throw new Error('Firebase CLI login is required to test rules.');

  const testCases = [
    {
      expectation: 'DENY',
      request: {path: '/databases/(default)/documents/users/user-a', method: 'get'},
    },
    {
      expectation: 'ALLOW',
      request: {
        path: '/databases/(default)/documents/users/user-a',
        method: 'get',
        auth: auth('user-a'),
      },
      resource: {data: {role: 'manager', restaurantId: 'york', restaurantIds: ['york']}},
    },
    {
      expectation: 'DENY',
      request: {
        path: '/databases/(default)/documents/users/user-b',
        method: 'get',
        auth: auth('user-a'),
      },
      resource: {data: {role: 'employee', restaurantId: 'york'}},
    },
    {
      expectation: 'ALLOW',
      request: {
        path: '/databases/(default)/documents/restaurants/york/openinglist/task-1',
        method: 'get',
        auth: auth('user-a'),
      },
      resource: {data: {name: 'Open'}},
      functionMocks: [
        {
          function: 'get',
          args: [{exactValue: '/databases/(default)/documents/users/user-a'}],
          result: {value: {data: {role: 'manager', restaurantId: 'york', restaurantIds: ['york']}}},
        },
        {
          function: 'exists',
          args: [{exactValue: '/databases/(default)/documents/users/user-a'}],
          result: {value: true},
        },
        {
          function: 'exists',
          args: [{exactValue: '/databases/(default)/documents/users/user-a/memberships/york'}],
          result: {value: false},
        },
      ],
    },
    {
      expectation: 'DENY',
      request: {
        path: '/databases/(default)/documents/restaurants/ilkley/openinglist/task-1',
        method: 'get',
        auth: auth('user-a'),
      },
      resource: {data: {name: 'Open'}},
      functionMocks: [
        {
          function: 'get',
          args: [{exactValue: '/databases/(default)/documents/users/user-a'}],
          result: {value: {data: {role: 'manager', restaurantId: 'york', restaurantIds: ['york']}}},
        },
        {
          function: 'exists',
          args: [{exactValue: '/databases/(default)/documents/users/user-a'}],
          result: {value: true},
        },
        {
          function: 'exists',
          args: [{exactValue: '/databases/(default)/documents/users/user-a/memberships/ilkley'}],
          result: {value: false},
        },
      ],
    },
    {
      expectation: 'DENY',
      request: {
        path: '/databases/(default)/documents/users/user-a',
        method: 'update',
        auth: auth('user-a'),
        resource: {data: {role: 'manager', platformRole: 'super_admin', restaurantId: 'york'}},
      },
      resource: {data: {role: 'manager', restaurantId: 'york'}},
    },
    {
      expectation: 'DENY',
      request: {
        path: '/databases/(default)/documents/restaurants/york',
        method: 'get',
      },
      resource: {data: {name: 'York'}},
    },
    {
      expectation: 'DENY',
      request: {
        path: '/databases/(default)/documents/users/user-a',
        method: 'update',
        auth: auth('user-a'),
        resource: {data: {role: 'manager', restaurantId: 'york', restaurantIds: ['york', 'ilkley']}},
      },
      resource: {data: {role: 'manager', restaurantId: 'york', restaurantIds: ['york']}},
    },
    {
      expectation: 'ALLOW',
      request: {
        path: '/databases/(default)/documents/restaurants/york/fridgelogs/fridge-1',
        method: 'update',
        auth: auth('user-a'),
        resource: {data: {am: '4'}},
      },
      resource: {data: {am: ''}},
      functionMocks: [
        {
          function: 'get',
          args: [{exactValue: '/databases/(default)/documents/users/user-a'}],
          result: {value: {data: {role: 'employee', restaurantId: 'york', restaurantIds: ['york']}}},
        },
        {
          function: 'exists',
          args: [{exactValue: '/databases/(default)/documents/users/user-a'}],
          result: {value: true},
        },
        {
          function: 'exists',
          args: [{exactValue: '/databases/(default)/documents/users/user-a/memberships/york'}],
          result: {value: false},
        },
      ],
    },
    {
      expectation: 'DENY',
      request: {
        path: '/databases/(default)/documents/restaurants/york/users/staff-1',
        method: 'create',
        auth: auth('user-a'),
        resource: {data: {email: 'staff@example.com', fullName: 'Staff', role: 'employee', restaurantId: 'york', authUid: 'staff-1'}},
      },
      functionMocks: [
        {
          function: 'get',
          args: [{exactValue: '/databases/(default)/documents/users/user-a'}],
          result: {value: {data: {role: 'employee', restaurantId: 'york', restaurantIds: ['york']}}},
        },
        {
          function: 'exists',
          args: [{exactValue: '/databases/(default)/documents/users/user-a'}],
          result: {value: true},
        },
        {
          function: 'exists',
          args: [{exactValue: '/databases/(default)/documents/users/user-a/memberships/york'}],
          result: {value: false},
        },
      ],
    },
    {
      expectation: 'DENY',
      request: {
        path: '/databases/(default)/documents/users/staff-1',
        method: 'create',
        auth: auth('user-a'),
        resource: {data: {email: 'staff@example.com', fullName: 'Staff', role: 'super_admin', restaurantId: 'york'}},
      },
      functionMocks: [
        {
          function: 'get',
          args: [{exactValue: '/databases/(default)/documents/users/user-a'}],
          result: {value: {data: {role: 'manager', restaurantId: 'york', restaurantIds: ['york']}}},
        },
        {
          function: 'exists',
          args: [{exactValue: '/databases/(default)/documents/users/user-a'}],
          result: {value: true},
        },
        {
          function: 'exists',
          args: [{exactValue: '/databases/(default)/documents/users/user-a/memberships/york'}],
          result: {value: false},
        },
      ],
    },
    {
      expectation: 'ALLOW',
      request: {
        path: '/databases/(default)/documents/restaurants/york/users/staff-1',
        method: 'delete',
        auth: auth('user-a'),
      },
      resource: {data: {email: 'staff@example.com', role: 'employee', restaurantId: 'york'}},
      functionMocks: [
        {
          function: 'get',
          args: [{exactValue: '/databases/(default)/documents/users/user-a'}],
          result: {value: {data: {role: 'manager', restaurantId: 'york', restaurantIds: ['york']}}},
        },
        {
          function: 'exists',
          args: [{exactValue: '/databases/(default)/documents/users/user-a'}],
          result: {value: true},
        },
        {
          function: 'exists',
          args: [{exactValue: '/databases/(default)/documents/users/user-a/memberships/york'}],
          result: {value: false},
        },
      ],
    },
    {
      expectation: 'DENY',
      request: {
        path: '/databases/(default)/documents/userEmails/staff@example.com',
        method: 'create',
        auth: auth('user-a'),
        resource: {data: {uid: 'staff-1', email: 'staff@example.com', restaurantId: 'york'}},
      },
      functionMocks: [
        {
          function: 'get',
          args: [{exactValue: '/databases/(default)/documents/users/user-a'}],
          result: {value: {data: {role: 'employee', restaurantId: 'york', restaurantIds: ['york']}}},
        },
        {
          function: 'exists',
          args: [{exactValue: '/databases/(default)/documents/users/user-a'}],
          result: {value: true},
        },
        {
          function: 'exists',
          args: [{exactValue: '/databases/(default)/documents/users/user-a/memberships/york'}],
          result: {value: false},
        },
      ],
    },
    {
      expectation: 'ALLOW',
      request: {
        path: '/databases/(default)/documents/userEmails/staff@example.com',
        method: 'create',
        auth: auth('user-a'),
        resource: {data: {uid: 'staff-1', email: 'staff@example.com', restaurantId: 'york'}},
      },
      functionMocks: [
        {
          function: 'get',
          args: [{exactValue: '/databases/(default)/documents/users/user-a'}],
          result: {value: {data: {role: 'manager', restaurantId: 'york', restaurantIds: ['york']}}},
        },
        {
          function: 'exists',
          args: [{exactValue: '/databases/(default)/documents/users/user-a'}],
          result: {value: true},
        },
        {
          function: 'exists',
          args: [{exactValue: '/databases/(default)/documents/users/user-a/memberships/york'}],
          result: {value: false},
        },
      ],
    },
  ];

  const response = await fetch('https://firebaserules.googleapis.com/v1/projects/chefflow-c8581:test', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      source: {files: [{name: 'firestore.rules', content: rules}]},
      testSuite: {testCases},
    }),
  });
  const body = await response.json();
  if (!response.ok) {
    console.error(JSON.stringify(body, null, 2));
    process.exit(1);
  }
  const results = body.testResults || [];
  results.forEach((result, index) => {
    console.log(`${index + 1}. ${result.state} for expected ${testCases[index].expectation}`);
    if (result.state !== 'SUCCESS' && result.debugMessages) {
      console.log(result.debugMessages.join('\n'));
    }
  });
  const mismatches = results.filter((result) => result.state !== 'SUCCESS');
  if (mismatches.length) {
    console.error(`Rules tests failed: ${mismatches.length}`);
    process.exit(1);
  }
  console.log('All rules tests matched expected allow/deny results.');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
