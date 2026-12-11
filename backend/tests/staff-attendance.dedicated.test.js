import { defineStaffAttendanceSuite } from './suites/staff-attendance.suite.js';

// Same assertions with each institute on its own dedicated database.
defineStaffAttendanceSuite({ mode: 'DEDICATED' });
