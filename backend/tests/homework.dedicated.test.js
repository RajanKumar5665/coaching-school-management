import { defineHomeworkSuite } from './suites/homework.suite.js';

// Same assertions with each institute on its own dedicated database.
defineHomeworkSuite({ mode: 'DEDICATED' });
