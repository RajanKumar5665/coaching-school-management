import { defineAdmissionsStaffEnrollmentSuite } from './suites/admissions-staff-enrollment.suite.js';

// Same assertions with each institute on its own dedicated database.
defineAdmissionsStaffEnrollmentSuite({ mode: 'DEDICATED' });
