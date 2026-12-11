import { defineInstituteOperationsSuite } from './suites/institute-operations.suite.js';

// Same Phase 3 assertions with every institute on its own dedicated database (DB1, DB2, DB3).
defineInstituteOperationsSuite({ mode: 'DEDICATED' });
