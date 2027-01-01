#!/usr/bin/env node
"use strict";
const fs = require("node:fs");
const path = require("node:path");
const { buildOpenApiSpec } = require("../dist/openapi");

const out = path.join(__dirname, "..", "ops", "openapi.json");
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, JSON.stringify(buildOpenApiSpec(), null, 2) + "\n");
console.log("Wrote", out);
