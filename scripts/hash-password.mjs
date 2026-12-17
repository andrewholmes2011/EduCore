#!/usr/bin/env node
// scripts/hash-password.mjs
//
// Generates the `password_hash` value stored in the teachers table.
// Format: pbkdf2$<iterations>$<salt-b64url>$<hash-b64url>
//
// Usage:
//   node scripts/hash-password.mjs 'my-password'
//   PASSWORD='my-password' node scripts/hash-password.mjs

import { pbkdf2Sync, randomBytes } from "node:crypto";

const ITERATIONS = 100_000;
const KEY_LENGTH = 32;

const password = process.argv[2] ?? process.env.PASSWORD;

if (!password) {
  console.error("Usage: node scripts/hash-password.mjs <password>");
  process.exit(1);
}

const b64url = (buf) =>
  buf.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

const salt = randomBytes(16);
const hash = pbkdf2Sync(password, salt, ITERATIONS, KEY_LENGTH, "sha256");

console.log(`pbkdf2$${ITERATIONS}$${b64url(salt)}$${b64url(hash)}`);
