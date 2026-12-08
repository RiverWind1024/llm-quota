import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { fetchOpenCodeStatsFromDb } from "../dist/stats/opencode.js";

async function makeDb(name, initSql) {
  const { DatabaseSync } = await import("node:sqlite");
  const dir = path.join(os.tmpdir(), "opencode", "llm-quota-test");
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, name);
  try { fs.unlinkSync(file); } catch {}
  const db = new DatabaseSync(file);
  db.exec(initSql);
  db.close();
  return file;
}

test("stats: 读取 v2 session_message schema (model 维度)", async () => {
  const db = await makeDb("v2.db", `
    CREATE TABLE session_v2 (id text primary key);
    CREATE TABLE session_message (id text primary key, session_id text, type text, seq integer, time_created integer, time_updated integer, data text);
    INSERT INTO session_v2(id) VALUES ('s1'),('s2');
    INSERT INTO session_message VALUES
      ('m1','s1','assistant',1,1796699302519,1796699302519,'{"model":{"providerID":"opencode-go","id":"glm-5.3"},"cost":0,"tokens":{"input":100,"output":20,"reasoning":5,"cache":{"read":1000,"write":0}},"time":{"created":1796699302519}}'),
      ('m2','s1','assistant',2,1796699303000,1796699303000,'{"model":{"providerID":"opencode-go","id":"glm-5.3"},"cost":0.5,"tokens":{"input":10,"output":2,"reasoning":1,"cache":{"read":100,"write":0}},"time":{"created":1796699303000}}'),
      ('m3','s2','assistant',1,1796600000000,1796600000000,'{"model":{"providerID":"opencode","id":"big-pickle"},"cost":0,"tokens":{"input":3,"output":4,"reasoning":0,"cache":{"read":0,"write":0}},"time":{"created":1796600000000}}'),
      ('m4','s2','user',2,1796600001000,1796600001000,'{"content":"hi"}');
  `);
  const snap = await fetchOpenCodeStatsFromDb(db, "all", "model");
  assert.equal(snap.error, undefined);
  assert.equal(snap.totals.messages, 3);
  assert.equal(snap.totals.sessions, 2);
  assert.equal(snap.activeDays, 2);
  assert.equal(snap.totals.input, 113);
  assert.equal(snap.totals.output, 26);
  assert.equal(snap.totals.reasoning, 6);
  assert.equal(snap.totals.cacheRead, 1100);
  assert.equal(snap.totals.cost, 0.5);
  assert.equal(snap.cacheHitRate, 1100 / (1100 + 113));
  assert.equal(snap.rows.length, 2);
  const glm = snap.rows.find(m => m.modelID === "glm-5.3");
  assert.equal(glm.providerID, "opencode-go");
  assert.equal(glm.messages, 2);
  assert.equal(snap.daily.length > 0, true);
});

test("stats: provider 维度聚合", async () => {
  const db = await makeDb("v2p.db", `
    CREATE TABLE session_message (id text primary key, session_id text, type text, seq integer, time_created integer, time_updated integer, data text);
    INSERT INTO session_message VALUES
      ('m1','s1','assistant',1,1796699302519,1796699302519,'{"model":{"providerID":"opencode-go","id":"glm-5.3"},"cost":0,"tokens":{"input":100,"output":20,"reasoning":0,"cache":{"read":0,"write":0}}}'),
      ('m2','s1','assistant',2,1796699303000,1796699303000,'{"model":{"providerID":"opencode-go","id":"kimi"},"cost":0,"tokens":{"input":10,"output":2,"reasoning":0,"cache":{"read":0,"write":0}}}'),
      ('m3','s2','assistant',1,1796600000000,1796600000000,'{"model":{"providerID":"opencode","id":"big-pickle"},"cost":0,"tokens":{"input":3,"output":4,"reasoning":0,"cache":{"read":0,"write":0}}}');
  `);
  const snap = await fetchOpenCodeStatsFromDb(db, "all", "provider");
  assert.equal(snap.rows.length, 2);
  const go = snap.rows.find(r => r.providerID === "opencode-go");
  assert.equal(go.messages, 2);
  assert.equal(go.input, 110);
});

test("stats: 回退旧 message schema", async () => {
  const db = await makeDb("v1.db", `
    CREATE TABLE message (id text primary key, session_id text, time_created integer, time_updated integer, data text);
    INSERT INTO message VALUES
      ('m1','s1',1793245318324,1793245318324,'{"role":"assistant","providerID":"opencode","modelID":"big-pickle","cost":0,"tokens":{"input":907,"output":402,"reasoning":516,"cache":{"write":0,"read":41472}}}'),
      ('m2','s1',1793245319000,1793245319000,'{"role":"user","providerID":"opencode","modelID":"big-pickle"}');
  `);
  const snap = await fetchOpenCodeStatsFromDb(db, "all", "model");
  assert.equal(snap.error, undefined);
  assert.equal(snap.totals.messages, 1);
  assert.equal(snap.totals.sessions, 1);
  assert.equal(snap.rows[0].modelID, "big-pickle");
  assert.equal(snap.rows[0].providerID, "opencode");
  assert.equal(snap.totals.cacheRead, 41472);
});
