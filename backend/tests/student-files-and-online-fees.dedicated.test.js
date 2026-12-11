import { defineStudentFilesAndOnlineFeesSuite } from './suites/student-files-and-online-fees.suite.js';

// Same assertions with each institute on its own dedicated database.
defineStudentFilesAndOnlineFeesSuite({ mode: 'DEDICATED' });
