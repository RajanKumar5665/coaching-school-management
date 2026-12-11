import { defineBranchSuite } from './suites/branches.suite.js';

// Same assertions with each institute on its own dedicated database.
defineBranchSuite({ mode: 'DEDICATED' });
