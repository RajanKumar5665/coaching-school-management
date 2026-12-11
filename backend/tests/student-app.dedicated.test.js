import './helpers/ai-stub.js';

import { defineStudentAppSuite } from './suites/student-app.suite.js';

// Same assertions with each institute on its own dedicated database.
defineStudentAppSuite({ mode: 'DEDICATED' });
