import { defineOnlineExamsSuite } from './suites/online-exams.suite.js';

// Same assertions with each institute on its own dedicated database.
defineOnlineExamsSuite({ mode: 'DEDICATED' });
