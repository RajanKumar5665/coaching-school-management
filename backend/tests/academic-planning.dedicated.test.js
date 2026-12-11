import { defineAcademicPlanningSuite } from './suites/academic-planning.suite.js';

// Same assertions with each institute on its own dedicated database.
defineAcademicPlanningSuite({ mode: 'DEDICATED' });
