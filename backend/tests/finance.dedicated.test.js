import { defineFinanceSuite } from './suites/finance.suite.js';

// Same assertions with each institute on its own dedicated database.
defineFinanceSuite({ mode: 'DEDICATED' });
