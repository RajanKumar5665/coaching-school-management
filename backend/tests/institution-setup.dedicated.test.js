import { defineInstitutionSetupSuite } from './suites/institution-setup.suite.js';

// Same assertions with each institute on its own dedicated database.
defineInstitutionSetupSuite({ mode: 'DEDICATED' });
