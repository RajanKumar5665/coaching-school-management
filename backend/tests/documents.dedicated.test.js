import { defineDocumentsSuite } from './suites/documents.suite.js';

// Same assertions with each institute on its own dedicated database.
defineDocumentsSuite({ mode: 'DEDICATED' });
