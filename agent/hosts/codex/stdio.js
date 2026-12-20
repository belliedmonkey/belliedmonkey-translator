#!/usr/bin/env node
'use strict';
// H1 packaging launcher for Codex and local MCP stdio hosts.
//
// This file does not declare tools, receipts, or failure codes.
// It loads the W2 stdio kernel at agent/mcp-stdio.js in this process.
// Local stdio is the daily server. Remote MCP is published separately.
const path = require('path');

const kernel = path.join(__dirname, '..', '..', 'mcp-stdio.js');
require(kernel);
