import { defineExaminationsSuite } from './suites/examinations.suite.js';

// Same assertions with each institute on its own dedicated database.
defineExaminationsSuite({ mode: 'DEDICATED' });
