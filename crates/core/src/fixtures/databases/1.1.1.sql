-- A database as Orchevia 1.1.1 wrote it: made by its own code from invented
-- data, then dumped. The dates and folders are replaced. Never edit it to make a
-- test pass: databases like this one are on people's computers.
BEGIN TRANSACTION;
CREATE TABLE agent_profiles (
               id TEXT PRIMARY KEY,
               name TEXT NOT NULL,
               definition TEXT NOT NULL,
               created_at TEXT NOT NULL,
               updated_at TEXT NOT NULL
             );
INSERT INTO "agent_profiles" VALUES('profile-writer','Writer','{"id":"profile-writer","name":"Writer","adapter":"claude","model":"sonnet","effort":"high","extraArgs":[],"workingDirMode":"node","defaultTimeoutSecs":3600,"role":"Writes"}','2026-01-05T09:00:00.636503183+00:00','2026-01-05T09:00:00.636503183+00:00');
CREATE TABLE approved_files (key TEXT PRIMARY KEY, approved_at TEXT NOT NULL);
CREATE TABLE browser_activity (
   id INTEGER PRIMARY KEY AUTOINCREMENT,
   at INTEGER NOT NULL,
   browser TEXT NOT NULL,
   name TEXT NOT NULL,
   action TEXT NOT NULL,
   detail TEXT NOT NULL DEFAULT '',
   ok INTEGER NOT NULL
 );
CREATE TABLE browser_seen (browser TEXT PRIMARY KEY, at INTEGER NOT NULL);
CREATE TABLE generations (
               id TEXT PRIMARY KEY,
               goal TEXT NOT NULL,
               generator_profile TEXT NOT NULL DEFAULT '',
               proposal_json TEXT NOT NULL DEFAULT '',
               status TEXT NOT NULL DEFAULT 'proposed',
               created_at TEXT NOT NULL
             );
INSERT INTO "generations" VALUES('draft-1','A weekly report','profile-writer','{}','proposed','2026-01-05T09:00:00.730827268+00:00');
CREATE TABLE known_folders (
               path TEXT PRIMARY KEY,
               last_used TEXT NOT NULL
             );
INSERT INTO "known_folders" VALUES('{{folder}}','2026-01-05T09:00:00.700870969+00:00');
INSERT INTO "known_folders" VALUES('/home/person/project','2026-01-05T09:00:00.730933431+00:00');
CREATE TABLE mcp_servers (
               id TEXT PRIMARY KEY,
               name TEXT NOT NULL,
               definition TEXT NOT NULL,
               created_at TEXT NOT NULL,
               updated_at TEXT NOT NULL
             );
INSERT INTO "mcp_servers" VALUES('server-notes','notes','{"id":"server-notes","name":"notes","command":"notes-server","args":["--read-only"],"enabled":true}','2026-01-05T09:00:00.729947288+00:00','2026-01-05T09:00:00.729947288+00:00');
CREATE TABLE mcp_tools (
               server_id TEXT PRIMARY KEY REFERENCES mcp_servers(id) ON DELETE CASCADE,
               setup TEXT NOT NULL,
               tools TEXT NOT NULL,
               checked_at TEXT NOT NULL
             );
CREATE TABLE memories (
               id TEXT PRIMARY KEY,
               name TEXT NOT NULL,
               name_key TEXT NOT NULL UNIQUE,
               summary TEXT NOT NULL DEFAULT '',
               budget_chars INTEGER NOT NULL DEFAULT 8000,
               summarizer_profile_id TEXT,
               last_compaction_error TEXT,
               created_at TEXT NOT NULL,
               updated_at TEXT NOT NULL
             );
INSERT INTO "memories" VALUES('mem-9b7922c35c9b4cd780fab3596348e94d','Reports','reports','',8000,NULL,NULL,'2026-01-05T09:00:00Z','2026-01-05T09:00:00Z');
CREATE TABLE memory_entries (
               id INTEGER PRIMARY KEY AUTOINCREMENT,
               memory_id TEXT NOT NULL REFERENCES memories(id) ON DELETE CASCADE,
               run_id TEXT,
               workflow_name TEXT NOT NULL DEFAULT '',
               status TEXT NOT NULL DEFAULT '',
               text TEXT NOT NULL,
               folded INTEGER NOT NULL DEFAULT 0,
               created_at TEXT NOT NULL
             );
INSERT INTO "memory_entries" VALUES(1,'mem-9b7922c35c9b4cd780fab3596348e94d','run-done','Weekly report','succeeded','Readers want numbers',0,'2026-01-05T09:00:00Z');
CREATE TABLE node_results (
               id INTEGER PRIMARY KEY AUTOINCREMENT,
               run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
               node_id TEXT NOT NULL,
               status TEXT NOT NULL,
               exit_code INTEGER,
               stdout TEXT NOT NULL DEFAULT '',
               stderr TEXT NOT NULL DEFAULT '',
               error TEXT,
               started_at TEXT NOT NULL,
               finished_at TEXT
             , attempt INTEGER NOT NULL DEFAULT 1, duration_ms INTEGER NOT NULL DEFAULT 0, structured_json TEXT NOT NULL DEFAULT '{}');
INSERT INTO "node_results" VALUES(1,'run-done','start','succeeded',0,'','',NULL,'2026-01-05T09:00:00.638300504+00:00','2026-01-05T09:00:00.638300504+00:00',1,0,'{}');
INSERT INTO "node_results" VALUES(2,'run-done','write','succeeded',0,'Report for week 7
','',NULL,'2026-01-05T09:00:00.639025539+00:00','2026-01-05T09:00:00.665336378+00:00',1,26,'{"command":"echo ''Report for week 7''","outputFolder":"{{folder}}"}');
INSERT INTO "node_results" VALUES(3,'run-done','gate','paused',NULL,'','','Waiting for human approval.','2026-01-05T09:00:00.666468339+00:00','2026-01-05T09:00:00.666468339+00:00',1,0,'{}');
INSERT INTO "node_results" VALUES(4,'run-done','gate','approved',0,'Good','',NULL,'2026-01-05T09:00:00.667086169+00:00','2026-01-05T09:00:00.667086169+00:00',1,0,'{}');
INSERT INTO "node_results" VALUES(5,'run-done','send','succeeded',0,'Sent
','',NULL,'2026-01-05T09:00:00.668626310+00:00','2026-01-05T09:00:00.695353203+00:00',1,26,'{"command":"echo Sent","outputFolder":"{{folder}}"}');
INSERT INTO "node_results" VALUES(6,'run-done','end','succeeded',0,'','',NULL,'2026-01-05T09:00:00.696600995+00:00','2026-01-05T09:00:00.696600995+00:00',1,0,'{}');
INSERT INTO "node_results" VALUES(7,'run-waits','start','succeeded',0,'','',NULL,'2026-01-05T09:00:00.700144892+00:00','2026-01-05T09:00:00.700144892+00:00',1,0,'{}');
INSERT INTO "node_results" VALUES(8,'run-waits','write','succeeded',0,'Report for week 7
','',NULL,'2026-01-05T09:00:00.701009453+00:00','2026-01-05T09:00:00.727374475+00:00',1,26,'{"command":"echo ''Report for week 7''","outputFolder":"{{folder}}"}');
INSERT INTO "node_results" VALUES(9,'run-waits','gate','paused',NULL,'','','Waiting for human approval.','2026-01-05T09:00:00.728475448+00:00','2026-01-05T09:00:00.728475448+00:00',1,0,'{}');
INSERT INTO "node_results" VALUES(10,'run-killed','start','succeeded',NULL,'','',NULL,'2026-01-05T09:00:00.729110500+00:00','2026-01-05T09:00:00.729110500+00:00',1,0,'{}');
INSERT INTO "node_results" VALUES(11,'run-killed','write','running',NULL,'Half of the report','',NULL,'2026-01-05T09:00:00.729186606+00:00',NULL,1,0,'{}');
CREATE TABLE notifications (
               id INTEGER PRIMARY KEY AUTOINCREMENT,
               kind TEXT NOT NULL,
               title TEXT NOT NULL DEFAULT '',
               body TEXT NOT NULL DEFAULT '',
               run_id TEXT,
               created_at TEXT NOT NULL,
               read INTEGER NOT NULL DEFAULT 0
             );
INSERT INTO "notifications" VALUES(1,'approval','Approval needed','Workflow ''Weekly report'' waits for approval.','run-done','2026-01-05T09:00:00.666714659+00:00',0);
INSERT INTO "notifications" VALUES(2,'approval','Approval needed','Workflow ''Weekly report'' waits for approval.','run-waits','2026-01-05T09:00:00.728755683+00:00',0);
INSERT INTO "notifications" VALUES(3,'approval','Weekly report waits','Read it','run-waits','2026-01-05T09:00:00.730972005+00:00',0);
CREATE TABLE observation_counts (
               key TEXT PRIMARY KEY,
               count INTEGER NOT NULL DEFAULT 0
             );
CREATE TABLE preferences (
               key TEXT PRIMARY KEY,
               scope TEXT NOT NULL DEFAULT '*',
               value TEXT NOT NULL,
               source TEXT NOT NULL DEFAULT 'accepted',
               enabled INTEGER NOT NULL DEFAULT 1,
               note TEXT NOT NULL DEFAULT '',
               updated_at TEXT NOT NULL
             );
INSERT INTO "preferences" VALUES('language','*','"Simple English"','manual',1,'For reports','2026-01-05T09:00:00.730169242+00:00');
CREATE TABLE recovery_requests (request_id TEXT PRIMARY KEY, source_run_id TEXT NOT NULL, run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE, choices TEXT NOT NULL);
CREATE TABLE recovery_results (run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE, node_id TEXT NOT NULL, visit INTEGER NOT NULL, definition TEXT NOT NULL, PRIMARY KEY(run_id,node_id,visit));
CREATE TABLE run_feedback (
               id INTEGER PRIMARY KEY AUTOINCREMENT,
               run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
               node_id TEXT NOT NULL,
               result_id INTEGER,
               text TEXT NOT NULL,
               status TEXT NOT NULL,
               decision TEXT NOT NULL DEFAULT '',
               target_node_id TEXT,
               check_result_id INTEGER,
               correction_result_ids TEXT NOT NULL DEFAULT '[]',
               round INTEGER,
               carried_from INTEGER,
               acknowledged INTEGER NOT NULL DEFAULT 0,
               created_at TEXT NOT NULL,
               updated_at TEXT NOT NULL
             );
CREATE TABLE run_requests (
   id TEXT PRIMARY KEY,
   body TEXT NOT NULL,
   expires_at INTEGER NOT NULL,
   status TEXT NOT NULL DEFAULT 'waiting',
   answer TEXT NOT NULL DEFAULT ''
 );
CREATE TABLE runs (
               id TEXT PRIMARY KEY,
               workflow_id TEXT NOT NULL REFERENCES workflows(id) ON DELETE CASCADE,
               status TEXT NOT NULL,
               started_at TEXT NOT NULL,
               finished_at TEXT
             , inputs TEXT NOT NULL DEFAULT '{}', execution_json TEXT NOT NULL DEFAULT '{}', workflow_definition TEXT, parent_run_id TEXT REFERENCES runs(id) ON DELETE CASCADE, parent_result_id INTEGER, item_index INTEGER, nested_definitions TEXT, owner TEXT, cancel_requested INTEGER NOT NULL DEFAULT 0);
INSERT INTO "runs" VALUES('run-done','wf-report','succeeded','2026-01-05T09:00:00.637444821+00:00','2026-01-05T09:00:00.697657633+00:00','{"week":"week 7"}','{"options":{"dryRun":false,"fixtures":{},"ignoreSavedLimits":false},"recoveryChoices":{},"resolvedLimits":{},"consumedAgentAttempts":0,"feedback":{"closed":true},"workspace":"{{folder}}"}','{"schemaVersion":6,"id":"wf-report","name":"Weekly report","nodes":[{"id":"start","type":"start","position":{"x":0.0,"y":0.0},"config":{"args":[],"extendOnOutput":false}},{"id":"write","type":"command","position":{"x":200.0,"y":0.0},"config":{"executable":"echo","args":["Report for {{input.week}}"],"extendOnOutput":false},"label":"Write the report"},{"id":"gate","type":"approval","position":{"x":400.0,"y":0.0},"config":{"args":[],"extendOnOutput":false},"label":"Read it"},{"id":"send","type":"command","position":{"x":600.0,"y":0.0},"config":{"executable":"echo","args":["Sent"],"extendOnOutput":false},"label":"Send it"},{"id":"end","type":"end","position":{"x":800.0,"y":0.0},"config":{"args":[],"extendOnOutput":false}}],"edges":[{"id":"e1","source":"start","target":"write"},{"id":"e2","source":"write","target":"gate"},{"id":"e3","source":"gate","target":"send"},{"id":"e4","source":"send","target":"end"}],"inputs":[{"name":"week","label":"Week","default":"this week","required":true}]}',NULL,NULL,NULL,NULL,NULL,0);
INSERT INTO "runs" VALUES('run-waits','wf-report','paused','2026-01-05T09:00:00.699111439+00:00','2026-01-05T09:00:00.728626646+00:00','{"week":"week 7"}','{"options":{"dryRun":false,"fixtures":{},"ignoreSavedLimits":false},"recoveryChoices":{},"resolvedLimits":{},"consumedAgentAttempts":0,"workspace":"{{folder}}"}','{"schemaVersion":6,"id":"wf-report","name":"Weekly report","nodes":[{"id":"start","type":"start","position":{"x":0.0,"y":0.0},"config":{"args":[],"extendOnOutput":false}},{"id":"write","type":"command","position":{"x":200.0,"y":0.0},"config":{"executable":"echo","args":["Report for {{input.week}}"],"extendOnOutput":false},"label":"Write the report"},{"id":"gate","type":"approval","position":{"x":400.0,"y":0.0},"config":{"args":[],"extendOnOutput":false},"label":"Read it"},{"id":"send","type":"command","position":{"x":600.0,"y":0.0},"config":{"executable":"echo","args":["Sent"],"extendOnOutput":false},"label":"Send it"},{"id":"end","type":"end","position":{"x":800.0,"y":0.0},"config":{"args":[],"extendOnOutput":false}}],"edges":[{"id":"e1","source":"start","target":"write"},{"id":"e2","source":"write","target":"gate"},{"id":"e3","source":"gate","target":"send"},{"id":"e4","source":"send","target":"end"}],"inputs":[{"name":"week","label":"Week","default":"this week","required":true}]}',NULL,NULL,NULL,NULL,NULL,0);
INSERT INTO "runs" VALUES('run-killed','wf-report','running','2026-01-05T09:00:00.728857828+00:00',NULL,'{"week":"week 7"}','{"options":{"dryRun":false,"fixtures":{},"ignoreSavedLimits":false},"recoveryChoices":{},"resolvedLimits":{},"consumedAgentAttempts":0}','{"schemaVersion":6,"id":"wf-report","name":"Weekly report","nodes":[{"id":"start","type":"start","position":{"x":0.0,"y":0.0},"config":{"args":[],"extendOnOutput":false}},{"id":"write","type":"command","position":{"x":200.0,"y":0.0},"config":{"executable":"echo","args":["Report for {{input.week}}"],"extendOnOutput":false},"label":"Write the report"},{"id":"gate","type":"approval","position":{"x":400.0,"y":0.0},"config":{"args":[],"extendOnOutput":false},"label":"Read it"},{"id":"send","type":"command","position":{"x":600.0,"y":0.0},"config":{"executable":"echo","args":["Sent"],"extendOnOutput":false},"label":"Send it"},{"id":"end","type":"end","position":{"x":800.0,"y":0.0},"config":{"args":[],"extendOnOutput":false}}],"edges":[{"id":"e1","source":"start","target":"write"},{"id":"e2","source":"write","target":"gate"},{"id":"e3","source":"gate","target":"send"},{"id":"e4","source":"send","target":"end"}],"inputs":[{"name":"week","label":"Week","default":"this week","required":true}]}',NULL,NULL,NULL,NULL,NULL,0);
CREATE TABLE schedules (
               id TEXT PRIMARY KEY,
               name TEXT NOT NULL,
               definition TEXT NOT NULL,
               created_at TEXT NOT NULL,
               updated_at TEXT NOT NULL
             );
INSERT INTO "schedules" VALUES('schedule-monday','Every Monday','{"id":"schedule-monday","name":"Every Monday","workflowId":"wf-report","inputs":{"week":"last week"},"kind":{"kind":"weekly","weekday":"mon","hour":9,"minute":0},"timezone":"utc","enabled":true,"trusted":true,"missedPolicy":"runOnce","lastRunAt":"2026-01-05T09:00:00Z","nextRunAt":"2026-01-12T09:00:00Z","lastStatus":"succeeded"}','2026-01-05T09:00:00.729443877+00:00','2026-01-05T09:00:00.729443877+00:00');
INSERT INTO "schedules" VALUES('schedule-off','Off','{"id":"schedule-off","name":"Off","workflowId":"wf-news","kind":{"kind":"daily","hour":7,"minute":30},"timezone":"local","enabled":false,"trusted":false,"missedPolicy":"skip"}','2026-01-05T09:00:00.729637136+00:00','2026-01-05T09:00:00.729637136+00:00');
CREATE TABLE settings (
               key TEXT PRIMARY KEY,
               value TEXT NOT NULL
             );
INSERT INTO "settings" VALUES('notifications.prefs','{"onApproval":true,"onFailure":false,"onActionableFindings":true,"onScheduledSuccess":true,"onFeedbackNeedsAction":true}');
INSERT INTO "settings" VALUES('sample.setting','kept');
INSERT INTO "settings" VALUES('app.lastVersion','1.1.1');
CREATE TABLE shared_reports (
   id TEXT PRIMARY KEY,
   secret TEXT NOT NULL,
   run_id TEXT NOT NULL,
   title TEXT NOT NULL,
   device TEXT NOT NULL,
   created_at INTEGER NOT NULL,
   expires_at INTEGER NOT NULL
 );
CREATE TABLE user_templates (
               id TEXT PRIMARY KEY,
               name TEXT NOT NULL,
               definition TEXT NOT NULL,
               created_at TEXT NOT NULL,
               updated_at TEXT NOT NULL
             );
INSERT INTO "user_templates" VALUES('template-own','My report','{"id":"template-own","version":1,"name":"My report","description":"Own","category":"general","workflow":{"schemaVersion":6,"id":"wf-report","name":"Weekly report","nodes":[{"id":"start","type":"start","position":{"x":0.0,"y":0.0},"config":{"args":[],"extendOnOutput":false}},{"id":"write","type":"command","position":{"x":200.0,"y":0.0},"config":{"executable":"echo","args":["Report for {{input.week}}"],"extendOnOutput":false},"label":"Write the report"},{"id":"gate","type":"approval","position":{"x":400.0,"y":0.0},"config":{"args":[],"extendOnOutput":false},"label":"Read it"},{"id":"send","type":"command","position":{"x":600.0,"y":0.0},"config":{"executable":"echo","args":["Sent"],"extendOnOutput":false},"label":"Send it"},{"id":"end","type":"end","position":{"x":800.0,"y":0.0},"config":{"args":[],"extendOnOutput":false}}],"edges":[{"id":"e1","source":"start","target":"write"},{"id":"e2","source":"write","target":"gate"},{"id":"e3","source":"gate","target":"send"},{"id":"e4","source":"send","target":"end"}],"inputs":[{"name":"week","label":"Week","default":"this week","required":true}]}}','2026-01-05T09:00:00.730386978+00:00','2026-01-05T09:00:00.730386978+00:00');
CREATE TABLE watchers (
               id TEXT PRIMARY KEY,
               name TEXT NOT NULL,
               definition TEXT NOT NULL,
               created_at TEXT NOT NULL,
               updated_at TEXT NOT NULL
             );
INSERT INTO "watchers" VALUES('watcher-reviews','Reviews','{"id":"watcher-reviews","name":"Reviews","workflowId":"wf-report","kind":"reviewRequested","repoDir":"/home/person/project","enabled":true,"checkIntervalSecs":900,"lastHeadSha":"abc123","lastCheckedAt":"2026-01-05T09:00:00Z","lastResult":"nothing new"}','2026-01-05T09:00:00.729797742+00:00','2026-01-05T09:00:00.729797742+00:00');
CREATE TABLE workflow_files (
   workflow_id TEXT PRIMARY KEY REFERENCES workflows(id) ON DELETE CASCADE,
   folder TEXT NOT NULL,
   file TEXT NOT NULL,
   base_file TEXT NOT NULL,
   base_workflow TEXT NOT NULL
 );
CREATE TABLE workflow_history (
   id INTEGER PRIMARY KEY AUTOINCREMENT,
   workflow_id TEXT NOT NULL REFERENCES workflows(id) ON DELETE CASCADE,
   reason TEXT NOT NULL,
   digest TEXT NOT NULL,
   definition TEXT NOT NULL,
   saved_at TEXT NOT NULL,
   kept_at TEXT NOT NULL
 );
CREATE TABLE workflows (
               id TEXT PRIMARY KEY,
               name TEXT NOT NULL,
               definition TEXT NOT NULL,
               created_at TEXT NOT NULL,
               updated_at TEXT NOT NULL
             , remote_at TEXT, file_path TEXT);
INSERT INTO "workflows" VALUES('wf-report','Weekly report','{"schemaVersion":6,"id":"wf-report","name":"Weekly report","nodes":[{"id":"start","type":"start","position":{"x":0.0,"y":0.0},"config":{"args":[],"extendOnOutput":false}},{"id":"write","type":"command","position":{"x":200.0,"y":0.0},"config":{"executable":"echo","args":["Report for {{input.week}}"],"extendOnOutput":false},"label":"Write the report"},{"id":"gate","type":"approval","position":{"x":400.0,"y":0.0},"config":{"args":[],"extendOnOutput":false},"label":"Read it"},{"id":"send","type":"command","position":{"x":600.0,"y":0.0},"config":{"executable":"echo","args":["Sent"],"extendOnOutput":false},"label":"Send it"},{"id":"end","type":"end","position":{"x":800.0,"y":0.0},"config":{"args":[],"extendOnOutput":false}}],"edges":[{"id":"e1","source":"start","target":"write"},{"id":"e2","source":"write","target":"gate"},{"id":"e3","source":"gate","target":"send"},{"id":"e4","source":"send","target":"end"}],"inputs":[{"name":"week","label":"Week","default":"this week","required":true}]}','2026-01-05T09:00:00.636630325+00:00','2026-01-05T09:00:00.636630325+00:00',NULL,NULL);
INSERT INTO "workflows" VALUES('wf-news','Read the news','{"schemaVersion":6,"id":"wf-news","name":"Read the news","nodes":[{"id":"start","type":"start","position":{"x":0.0,"y":0.0},"config":{"args":[],"extendOnOutput":false}},{"id":"read","type":"agent","position":{"x":200.0,"y":0.0},"config":{"args":[],"agentProfileId":"profile-writer","prompt":"Summarize the news","extendOnOutput":false},"label":"Read"},{"id":"end","type":"end","position":{"x":400.0,"y":0.0},"config":{"args":[],"extendOnOutput":false}}],"edges":[{"id":"e1","source":"start","target":"read"},{"id":"e2","source":"read","target":"end"}]}','2026-01-05T09:00:00.636836569+00:00','2026-01-05T09:00:00.636836569+00:00',NULL,NULL);
CREATE INDEX idx_runs_workflow ON runs(workflow_id);
CREATE INDEX idx_node_results_run ON node_results(run_id);
CREATE INDEX idx_notifications_created ON notifications(created_at);
CREATE INDEX run_feedback_run ON run_feedback(run_id);
CREATE INDEX idx_memory_entries_memory ON memory_entries(memory_id);
CREATE UNIQUE INDEX idx_memory_entries_run ON memory_entries(memory_id, run_id);
CREATE INDEX browser_activity_of ON browser_activity(browser, id);
CREATE INDEX idx_workflow_history ON workflow_history(workflow_id, id);
CREATE INDEX idx_runs_parent ON runs(parent_run_id);
CREATE UNIQUE INDEX idx_runs_item ON runs(parent_result_id, item_index)
               WHERE parent_result_id IS NOT NULL;
DELETE FROM "sqlite_sequence";
INSERT INTO "sqlite_sequence" VALUES('node_results',11);
INSERT INTO "sqlite_sequence" VALUES('notifications',3);
INSERT INTO "sqlite_sequence" VALUES('memory_entries',1);
COMMIT;
