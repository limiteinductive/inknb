use crate::activity::ActivityItem;
use crate::hook::iso8601_now;
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashSet;
use std::fs;
use std::os::unix::fs::PermissionsExt;
use std::path::Path;
use uuid::Uuid;

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct EventInput {
    pub id: Uuid,
    pub document_id: Uuid,
    pub revision: u64,
    pub kind: String,
    pub occurred_at: String,
    pub payload: Value,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Event {
    pub cursor: u64,
    #[serde(flatten)]
    pub event: EventInput,
}

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct EventQuery {
    #[serde(default)]
    pub after: u64,
    pub document_id: Option<Uuid>,
    pub consumer: Option<String>,
    #[serde(default = "page_size")]
    pub limit: u32,
}

fn page_size() -> u32 {
    100
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EventPage {
    pub version: u32,
    pub events: Vec<Event>,
    pub next_cursor: u64,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ConsumerStatusUpdate {
    pub consumer: String,
    pub target: String,
    #[serde(default)]
    pub document_id: Option<Uuid>,
    #[serde(default)]
    pub kinds: Vec<String>,
    pub state: String,
    #[serde(default)]
    pub last_cursor: u64,
    #[serde(default)]
    pub failed_cursor: Option<u64>,
    #[serde(default)]
    pub failed_event_id: Option<Uuid>,
    #[serde(default)]
    pub failed_event_kind: Option<String>,
    #[serde(default)]
    pub failed_request_id: Option<Uuid>,
    #[serde(default)]
    pub attempts: u32,
    #[serde(default)]
    pub error: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConsumerStatus {
    pub name: String,
    pub target: String,
    pub document_id: Option<Uuid>,
    pub kinds: Vec<String>,
    pub connected: bool,
    pub state: String,
    pub last_cursor: u64,
    pub failed_cursor: Option<u64>,
    pub failed_event_id: Option<Uuid>,
    pub failed_event_kind: Option<String>,
    pub failed_request_id: Option<Uuid>,
    pub attempts: u32,
    pub error: Option<String>,
    pub dead_letters: u64,
    pub dead_letter_requests: Vec<DeadLetterRequest>,
    pub updated_at: String,
    pub last_seen_at: String,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeadLetterRequest {
    pub request_id: Uuid,
    pub attempts: u32,
    pub error: String,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DeadLetterInput {
    pub consumer: String,
    pub cursor: u64,
    pub event_id: Uuid,
    pub document_id: Uuid,
    pub kind: String,
    #[serde(default)]
    pub request_id: Option<Uuid>,
    pub attempts: u32,
    pub error: String,
    pub event: Value,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeadLetterRecord {
    pub id: u64,
    pub consumer: String,
    pub cursor: u64,
    pub event_id: Uuid,
    pub document_id: Uuid,
    pub kind: String,
    pub request_id: Option<Uuid>,
    pub attempts: u32,
    pub error: String,
    pub failed_at: String,
    pub event: Value,
}

pub struct EventStore {
    pub(crate) connection: Connection,
}

impl EventStore {
    pub fn open(directory: &Path) -> Result<Self, String> {
        let path = directory.join("automation.sqlite3");
        let connection = Connection::open(&path).map_err(|error| error.to_string())?;
        fs::set_permissions(path, fs::Permissions::from_mode(0o600))
            .map_err(|error| error.to_string())?;
        connection
            .busy_timeout(std::time::Duration::from_secs(5))
            .map_err(|error| error.to_string())?;
        connection.execute_batch(
            "PRAGMA journal_mode=WAL;
             PRAGMA synchronous=FULL;
             CREATE TABLE IF NOT EXISTS events (
                cursor INTEGER PRIMARY KEY AUTOINCREMENT,
                identity TEXT NOT NULL UNIQUE,
                document TEXT NOT NULL,
                content TEXT NOT NULL
             );
             CREATE INDEX IF NOT EXISTS events_document ON events(document, cursor);
             CREATE TABLE IF NOT EXISTS revisions (cursor INTEGER PRIMARY KEY AUTOINCREMENT, identity TEXT NOT NULL UNIQUE, document TEXT NOT NULL, content TEXT NOT NULL);
             CREATE INDEX IF NOT EXISTS revisions_document ON revisions(document,cursor);
             CREATE TABLE IF NOT EXISTS revision_checkpoints (cursor INTEGER PRIMARY KEY, document TEXT NOT NULL, text TEXT NOT NULL, format TEXT NOT NULL);
             CREATE INDEX IF NOT EXISTS revision_checkpoints_document ON revision_checkpoints(document,cursor);
             CREATE TABLE IF NOT EXISTS revision_heads (document TEXT PRIMARY KEY, text TEXT NOT NULL, format TEXT NOT NULL);
             CREATE TABLE IF NOT EXISTS document_snapshots (document TEXT PRIMARY KEY, content TEXT NOT NULL);
             CREATE TABLE IF NOT EXISTS decision_records (identity TEXT PRIMARY KEY, document TEXT NOT NULL, content TEXT NOT NULL);
             CREATE TABLE IF NOT EXISTS activities (identity TEXT PRIMARY KEY,document TEXT,cursor INTEGER NOT NULL,content TEXT NOT NULL,read INTEGER NOT NULL,resolved INTEGER NOT NULL,notified INTEGER NOT NULL DEFAULT 0);
             CREATE INDEX IF NOT EXISTS activities_cursor ON activities(cursor,identity);
             CREATE TABLE IF NOT EXISTS activity_dismissals (identity TEXT PRIMARY KEY,cursor INTEGER NOT NULL);
             CREATE TABLE IF NOT EXISTS activity_preferences (identity INTEGER PRIMARY KEY CHECK(identity=1),enabled INTEGER NOT NULL);
             INSERT OR IGNORE INTO activity_preferences(identity,enabled) VALUES(1,0);
             CREATE VIEW IF NOT EXISTS activity_inbox AS
             WITH candidates AS (
                SELECT *,
                  CASE WHEN json_extract(content,'$.kind') IN ('reply','question','suggestion')
                    THEN COALESCE(document || ':' || COALESCE(json_extract(content,'$.contextThreadId'),json_extract(content,'$.threadId')),identity)
                    ELSE identity END AS discussion
                FROM activities
                WHERE resolved=0
                  AND NOT EXISTS(SELECT 1 FROM activity_dismissals WHERE identity=activities.identity AND cursor>=activities.cursor)
                  AND (json_extract(content,'$.kind') IN ('question','reply','suggestion','decision','source','anchor','error')
                    OR json_extract(content,'$.attention')=1)
             ), ranked AS (
                SELECT *,
                  ROW_NUMBER() OVER (PARTITION BY discussion ORDER BY
                    CASE json_extract(content,'$.kind') WHEN 'question' THEN 0 WHEN 'suggestion' THEN 1 ELSE 2 END,cursor DESC,identity) AS position,
                  SUM(json_extract(content,'$.kind')='suggestion') OVER (PARTITION BY discussion) AS suggestions,
                  MIN(read) OVER (PARTITION BY discussion) AS discussion_read,
                  MAX(cursor) OVER (PARTITION BY discussion) AS discussion_cursor,
                  MAX(CASE WHEN read=0 AND notified<cursor THEN cursor ELSE 0 END) OVER (PARTITION BY discussion) AS notification_cursor
                FROM candidates
             )
             SELECT identity,document,discussion_cursor AS cursor,discussion_read AS read,resolved,notification_cursor,
               json_set(content,'$.cursor',discussion_cursor,'$.title',CASE
                 WHEN json_extract(content,'$.kind')='suggestion' AND suggestions>1 THEN suggestions || ' suggestions ready'
                 ELSE json_extract(content,'$.title') END) AS content
             FROM ranked WHERE position=1;
             CREATE TABLE IF NOT EXISTS consumers (name TEXT PRIMARY KEY, cursor INTEGER NOT NULL);
             CREATE TABLE IF NOT EXISTS deliveries (identity TEXT PRIMARY KEY, state TEXT NOT NULL, error TEXT);
             CREATE TABLE IF NOT EXISTS consumer_status (
                name TEXT PRIMARY KEY,
                target TEXT NOT NULL,
                document TEXT,
                kinds TEXT NOT NULL DEFAULT '',
                state TEXT NOT NULL,
                last_cursor INTEGER NOT NULL DEFAULT 0,
                failed_cursor INTEGER,
                failed_event_id TEXT,
                failed_event_kind TEXT,
                failed_request_id TEXT,
                attempts INTEGER NOT NULL DEFAULT 0,
                error TEXT,
                dead_letters INTEGER NOT NULL DEFAULT 0,
                updated_at TEXT NOT NULL,
                last_seen_at TEXT NOT NULL
             );
             CREATE TABLE IF NOT EXISTS consumer_dead_letters (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                consumer TEXT NOT NULL,
                cursor INTEGER NOT NULL,
                event_id TEXT NOT NULL,
                document TEXT NOT NULL,
                kind TEXT NOT NULL,
                request_id TEXT,
                attempts INTEGER NOT NULL,
                error TEXT NOT NULL,
                failed_at TEXT NOT NULL,
                event_json TEXT NOT NULL
             );
             CREATE INDEX IF NOT EXISTS consumer_dead_letters_consumer ON consumer_dead_letters(consumer, id);"
        ).map_err(|error| error.to_string())?;
        Ok(Self { connection })
    }

    pub fn append(&mut self, events: &[EventInput]) -> Result<(), String> {
        let transaction = self
            .connection
            .transaction()
            .map_err(|error| error.to_string())?;
        Self::append_events_to(&transaction, events)?;
        transaction.commit().map_err(|error| error.to_string())
    }

    pub(crate) fn append_events_to(
        transaction: &Connection,
        events: &[EventInput],
    ) -> Result<(), String> {
        for event in events {
            if ![
                "document.opened",
                "document.changed",
                "document.access_changed",
                "document.saved",
                "document.moved",
                "request.created",
                "request.updated",
                "proposal.created",
                "proposal.updated",
                "source.changed",
                "source.attached",
                "source.reviewed",
                "conversation.updated",
                "anchor.detached",
                "anchor.reattached",
                "decision.created",
                "decision.answered",
                "decision.acknowledged",
                "decision.withdrawn",
                "decision.superseded",
                "connection.changed",
                "component.mounted",
                "component.updated",
                "component.removed",
                "component.event",
                "preview.published",
                "preview.rendered",
                "preview.build",
                "operation.failed",
                "operation.recovered",
                "project.changed",
            ]
            .contains(&event.kind.as_str())
            {
                return Err("Unknown event kind.".into());
            }
            let content = serde_json::to_string(event).map_err(|error| error.to_string())?;
            let previous: Option<String> = transaction
                .query_row(
                    "SELECT content FROM events WHERE identity=?1",
                    [event.id.to_string()],
                    |row| row.get(0),
                )
                .optional()
                .map_err(|error| error.to_string())?;
            if previous
                .as_ref()
                .is_some_and(|previous| previous != &content)
            {
                return Err("An event identity already contains different content.".into());
            }
            let inserted = transaction
                .execute(
                    "INSERT OR IGNORE INTO events(identity,document,content) VALUES(?1,?2,?3)",
                    params![event.id.to_string(), event.document_id.to_string(), content],
                )
                .map_err(|error| error.to_string())?;
            if inserted == 0 {
                continue;
            }
            let cursor = transaction.last_insert_rowid() as u64;
            let payload = &event.payload;
            let thread_id = payload["threadId"]
                .as_str()
                .map(Uuid::parse_str)
                .transpose()
                .map_err(|error| error.to_string())?;
            let request_id = payload["requestId"]
                .as_str()
                .map(Uuid::parse_str)
                .transpose()
                .map_err(|error| error.to_string())?;
            if event.kind == "conversation.updated" {
                if payload["resolved"] == true {
                    transaction.execute("UPDATE activities SET resolved=1 WHERE document=?1 AND json_extract(content,'$.threadId')=?2 AND (?3=0 OR read=1 OR json_extract(content,'$.kind')!='reply')",params![event.document_id.to_string(),thread_id.map(|identity|identity.to_string()),payload["completion"] == true]).map_err(|error|error.to_string())?;
                } else if payload["message"]["author"] == "human" {
                    transaction.execute("UPDATE activities SET resolved=1 WHERE document=?1 AND json_extract(content,'$.threadId')=?2 AND json_extract(content,'$.kind')='question'",params![event.document_id.to_string(),thread_id.map(|identity|identity.to_string())]).map_err(|error|error.to_string())?;
                }
            }
            let mut resolved = false;
            let mut read = false;
            let (kind, target, title, detail) = match event.kind.as_str() {
                "conversation.updated"
                    if payload["message"]["author"] == "agent"
                        && (payload["message"]["awaitingHuman"] == true
                            || payload["message"]["status"] != "working")
                        && (payload["resolved"] != true || payload["completion"] == true) =>
                {
                    (
                        if payload["message"]["awaitingHuman"] == true {
                            "question"
                        } else {
                            "reply"
                        },
                        thread_id
                            .map(|identity| identity.to_string())
                            .unwrap_or_default(),
                        format!(
                            "{} {}",
                            payload["message"]["label"].as_str().unwrap_or("Agent"),
                            if payload["message"]["awaitingHuman"] == true {
                                "needs your answer"
                            } else {
                                "replied"
                            }
                        ),
                        payload["message"]["content"]
                            .as_str()
                            .unwrap_or_default()
                            .to_owned(),
                    )
                }
                "decision.created"
                | "decision.answered"
                | "decision.acknowledged"
                | "decision.withdrawn"
                | "decision.superseded" => {
                    resolved = payload["decision"]["status"] != "open";
                    read = resolved;
                    (
                        "decision",
                        payload["decisionId"].as_str().unwrap_or_default().into(),
                        payload["decision"]["question"]
                            .as_str()
                            .unwrap_or("A decision needs your answer")
                            .into(),
                        payload["decision"]["creator"]["name"]
                            .as_str()
                            .or_else(|| payload["decision"]["creator"]["label"].as_str())
                            .unwrap_or("Agent")
                            .into(),
                    )
                }
                "proposal.created" | "proposal.updated" => {
                    resolved = event.kind == "proposal.updated" && payload["status"] != "pending";
                    (
                        "suggestion",
                        payload["proposalId"].as_str().unwrap_or_default().into(),
                        match payload["status"].as_str() {
                            Some("applied") => "Suggestion accepted",
                            Some("rejected") => "Suggestion dismissed",
                            Some("conflict") => "Suggestion out of date",
                            _ => "Suggestion ready",
                        }
                        .into(),
                        payload["explanation"].as_str().unwrap_or_default().into(),
                    )
                }
                "request.created" | "request.updated" => {
                    let state = payload["state"].as_str().unwrap_or("pending");
                    resolved = state == "answered";
                    read = state != "failed";
                    (
                        "delivery",
                        request_id
                            .map(|identity| identity.to_string())
                            .unwrap_or_default(),
                        match state {
                            "failed" => "Delivery needs attention",
                            "sending" => "Sending to the agent",
                            "delivered" => "Sent to the agent",
                            "answered" => "Agent request answered",
                            _ => "Waiting to send to the agent",
                        }
                        .into(),
                        payload["error"].as_str().unwrap_or_default().into(),
                    )
                }
                "source.changed" | "source.reviewed" => {
                    resolved = event.kind == "source.reviewed";
                    (
                        "source",
                        payload["sourceId"].as_str().unwrap_or_default().into(),
                        if resolved {
                            "Source reviewed"
                        } else {
                            "A linked source changed"
                        }
                        .into(),
                        String::new(),
                    )
                }
                "anchor.detached" | "anchor.reattached" => {
                    resolved = event.kind == "anchor.reattached";
                    (
                        "anchor",
                        thread_id
                            .map(|identity| identity.to_string())
                            .unwrap_or_default(),
                        if resolved {
                            "Aside reattached"
                        } else {
                            "An aside needs a passage"
                        }
                        .into(),
                        String::new(),
                    )
                }
                "preview.build" => {
                    resolved = payload["build"].is_null();
                    read = payload["build"]["status"] != "failed";
                    (
                        "preview",
                        String::new(),
                        if resolved {
                            "Page build finished"
                        } else if read {
                            "Page is building"
                        } else {
                            "Page build failed"
                        }
                        .into(),
                        payload["build"]["message"]
                            .as_str()
                            .unwrap_or_default()
                            .into(),
                    )
                }
                "document.changed"
                    if payload["actor"]
                        .as_str()
                        .is_some_and(|actor| actor != "You") =>
                {
                    (
                        "change",
                        String::new(),
                        format!(
                            "{} updated the document",
                            payload["actor"].as_str().unwrap_or("Agent")
                        ),
                        String::new(),
                    )
                }
                "operation.failed" | "operation.recovered" => {
                    resolved = event.kind == "operation.recovered";
                    let category = payload["category"].as_str().unwrap_or("error");
                    read = category == "error";
                    (
                        category,
                        String::new(),
                        match category {
                            "save" => {
                                if resolved {
                                    "Document saved"
                                } else {
                                    "Your latest writing isn't saved"
                                }
                            }
                            "external" => {
                                if resolved {
                                    "File change handled"
                                } else {
                                    "There's a problem with this document's file"
                                }
                            }
                            "open" => {
                                if resolved {
                                    "Document opened"
                                } else {
                                    "Couldn't open a document"
                                }
                            }
                            _ => {
                                if resolved {
                                    "Issue cleared"
                                } else {
                                    "Something didn't work"
                                }
                            }
                        }
                        .into(),
                        payload["message"].as_str().unwrap_or_default().into(),
                    )
                }
                _ => continue,
            };
            let key_kind = match kind {
                "question" => "reply",
                "save" | "external" => "file",
                _ => kind,
            };
            let key = if target.is_empty() {
                format!("{}:{key_kind}", event.document_id)
            } else {
                format!("{}:{key_kind}:{target}", event.document_id)
            };
            let item = ActivityItem {
                key,
                document_id: (!event.document_id.is_nil()).then_some(event.document_id),
                thread_id,
                request_id,
                context_thread_id: payload["contextThreadId"].as_str().map(Uuid::parse_str).transpose().map_err(|error|error.to_string())?,
                decision_id: payload["decisionId"]
                    .as_str()
                    .map(Uuid::parse_str)
                    .transpose()
                    .map_err(|error| error.to_string())?,
                message_id: payload["message"]["id"]
                    .as_str()
                    .map(Uuid::parse_str)
                    .transpose()
                    .map_err(|error| error.to_string())?,
                attention: ["save", "external", "open"].contains(&kind)
                    || (kind == "delivery" && payload["state"] == "failed")
                    || (kind == "preview" && payload["build"]["status"] == "failed"),
                kind: kind.into(),
                title,
                detail: detail.chars().take(2000).collect(),
                occurred_at: event.occurred_at.clone(),
                cursor,
                read,
                resolved,
            };
            transaction.execute("INSERT INTO activities(identity,document,cursor,content,read,resolved) VALUES(?1,?2,?3,?4,?5,?6) ON CONFLICT(identity) DO UPDATE SET cursor=excluded.cursor,content=excluded.content,read=excluded.read,resolved=excluded.resolved",params![item.key,item.document_id.map(|identity|identity.to_string()),cursor,serde_json::to_string(&item).map_err(|error|error.to_string())?,item.read,item.resolved]).map_err(|error|error.to_string())?;
        }
        Ok(())
    }

    pub(crate) fn index_decisions(
        connection: &Connection,
        metadata: &Value,
        replace: bool,
    ) -> Result<(), String> {
        let document_id = metadata["documentId"]
            .as_str()
            .ok_or("The document needs an identity.")?;
        let Some(decisions) = metadata["decisions"].as_array() else {
            return Ok(());
        };
        for decision in decisions {
            let identity = decision["id"]
                .as_str()
                .ok_or("The decision needs an identity.")?;
            Uuid::parse_str(identity).map_err(|error| error.to_string())?;
            let existing_document: Option<String> = connection
                .query_row(
                    "SELECT document FROM decision_records WHERE identity=?1",
                    [identity],
                    |row| row.get(0),
                )
                .optional()
                .map_err(|error| error.to_string())?;
            if existing_document
                .as_deref()
                .is_some_and(|existing| existing != document_id)
            {
                return Err("This decision identity belongs to another document.".into());
            }
            let content = serde_json::to_string(decision).map_err(|error| error.to_string())?;
            if replace {
                connection.execute("INSERT INTO decision_records(identity,document,content) VALUES(?1,?2,?3) ON CONFLICT(identity) DO UPDATE SET content=excluded.content", params![identity,document_id,content]).map_err(|error| error.to_string())?;
            } else {
                connection.execute("INSERT OR IGNORE INTO decision_records(identity,document,content) VALUES(?1,?2,?3)", params![identity,document_id,content]).map_err(|error| error.to_string())?;
            }
        }
        Ok(())
    }

    pub fn read_decision(
        &self,
        decision_id: Uuid,
        document_id: Option<Uuid>,
    ) -> Result<Value, String> {
        let record: Option<(String, String)> = self.connection.query_row(
            "SELECT document,content FROM decision_records WHERE identity=?1 AND (?2 IS NULL OR document=?2)",
            params![decision_id.to_string(),document_id.map(|identity| identity.to_string())],
            |row| Ok((row.get(0)?, row.get(1)?)),
        ).optional().map_err(|error| error.to_string())?;
        let (document, decision) = record.ok_or("This decision is unavailable.")?;
        Ok(
            serde_json::json!({"documentId":document,"decision":serde_json::from_str::<Value>(&decision).map_err(|error| error.to_string())?}),
        )
    }

    pub fn read(&self, query: &EventQuery) -> Result<EventPage, String> {
        if query.limit == 0 || query.limit > 500 || query.after > i64::MAX as u64 {
            return Err("Use a cursor within the journal and a page size from 1 to 500.".into());
        }
        if query
            .consumer
            .as_ref()
            .is_some_and(|consumer| consumer.is_empty() || consumer.len() > 120)
        {
            return Err("Use a consumer name from 1 to 120 bytes.".into());
        }
        let mut after = query.after;
        if let Some(consumer) = &query.consumer {
            after = after.max(
                self.connection
                    .query_row(
                        "SELECT cursor FROM consumers WHERE name=?1",
                        [consumer],
                        |row| row.get(0),
                    )
                    .optional()
                    .map_err(|error| error.to_string())?
                    .unwrap_or(0),
            );
        }
        let document = query.document_id.map(|identity| identity.to_string());
        let mut statement = self.connection.prepare(
            "SELECT cursor,content FROM events WHERE cursor>?1 AND (?2 IS NULL OR document=?2) ORDER BY cursor LIMIT ?3"
        ).map_err(|error| error.to_string())?;
        let rows = statement
            .query_map(params![after, document, query.limit], |row| {
                Ok((row.get::<_, u64>(0)?, row.get::<_, String>(1)?))
            })
            .map_err(|error| error.to_string())?;
        let mut events = Vec::new();
        for row in rows {
            let (cursor, content) = row.map_err(|error| error.to_string())?;
            events.push(Event {
                cursor,
                event: serde_json::from_str(&content).map_err(|error| error.to_string())?,
            });
        }
        let next_cursor = events.last().map(|event| event.cursor).unwrap_or(after);
        Ok(EventPage {
            version: 1,
            events,
            next_cursor,
        })
    }

    pub fn acknowledge(&self, consumer: &str, cursor: u64) -> Result<(), String> {
        if consumer.is_empty() || consumer.len() > 120 {
            return Err("Use a consumer name from 1 to 120 bytes.".into());
        }
        let latest: u64 = self
            .connection
            .query_row("SELECT COALESCE(MAX(cursor),0) FROM events", [], |row| {
                row.get(0)
            })
            .map_err(|error| error.to_string())?;
        if cursor > latest {
            return Err("The cursor is beyond the journal.".into());
        }
        self.connection.execute(
            "INSERT INTO consumers(name,cursor) VALUES(?1,?2) ON CONFLICT(name) DO UPDATE SET cursor=MAX(cursor,excluded.cursor)",
            params![consumer,cursor],
        ).map_err(|error| error.to_string())?;
        Ok(())
    }

    pub fn begin_delivery(&self, identity: &str) -> Result<String, String> {
        let inserted = self
            .connection
            .execute(
                "INSERT OR IGNORE INTO deliveries(identity,state) VALUES(?1,'started')",
                [identity],
            )
            .map_err(|error| error.to_string())?;
        if inserted == 1 {
            return Ok("new".into());
        }
        let state: String = self
            .connection
            .query_row(
                "SELECT state FROM deliveries WHERE identity=?1",
                [identity],
                |row| row.get(0),
            )
            .map_err(|error| error.to_string())?;
        if state == "unstarted" {
            self.finish_delivery(identity, "started")?;
            return Ok("new".into());
        }
        Ok(state)
    }

    pub fn delivery(&self, identity: &str) -> Result<Option<String>, String> {
        self.connection
            .query_row(
                "SELECT state FROM deliveries WHERE identity=?1",
                [identity],
                |row| row.get(0),
            )
            .optional()
            .map_err(|error| error.to_string())
    }

    pub fn finish_delivery(&self, identity: &str, state: &str) -> Result<(), String> {
        self.connection
            .execute(
                "UPDATE deliveries SET state=?2 WHERE identity=?1",
                params![identity, state],
            )
            .map_err(|error| error.to_string())?;
        Ok(())
    }

    pub fn update_consumer_status(
        &self,
        update: &ConsumerStatusUpdate,
        connected: bool,
    ) -> Result<ConsumerStatus, String> {
        if update.consumer.is_empty() || update.consumer.len() > 120 {
            return Err("Use a consumer name from 1 to 120 bytes.".into());
        }
        if !["active", "retrying", "failed", "disconnected"].contains(&update.state.as_str()) {
            return Err("Unknown consumer state.".into());
        }
        let now = iso8601_now();
        let kinds = serde_json::to_string(&update.kinds).map_err(|error| error.to_string())?;
        let error_text = update
            .error
            .as_deref()
            .map(|text| text.chars().take(1000).collect::<String>());
        let target: String = update.target.chars().take(300).collect();
        self.connection
            .execute(
                "INSERT INTO consumer_status(
                    name, target, document, kinds, state, last_cursor, failed_cursor,
                    failed_event_id, failed_event_kind, failed_request_id, attempts,
                    error, dead_letters, updated_at, last_seen_at
                 ) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,0,?13,?13)
                 ON CONFLICT(name) DO UPDATE SET
                    target=excluded.target,
                    document=excluded.document,
                    kinds=excluded.kinds,
                    state=excluded.state,
                    last_cursor=MAX(consumer_status.last_cursor, excluded.last_cursor),
                    failed_cursor=excluded.failed_cursor,
                    failed_event_id=excluded.failed_event_id,
                    failed_event_kind=excluded.failed_event_kind,
                    failed_request_id=excluded.failed_request_id,
                    attempts=excluded.attempts,
                    error=excluded.error,
                    updated_at=excluded.updated_at,
                    last_seen_at=excluded.last_seen_at",
                params![
                    update.consumer,
                    target,
                    update.document_id.map(|id| id.to_string()),
                    kinds,
                    update.state,
                    update.last_cursor,
                    update.failed_cursor,
                    update.failed_event_id.map(|id| id.to_string()),
                    update.failed_event_kind,
                    update.failed_request_id.map(|id| id.to_string()),
                    update.attempts,
                    error_text,
                    now,
                ],
            )
            .map_err(|error| error.to_string())?;
        self.sync_consumer_activity(update, error_text.as_deref(), &now)?;
        self.consumer_status(&update.consumer, connected)?
            .ok_or_else(|| "The consumer status could not be stored.".into())
    }

    pub fn mark_consumer_disconnected(&self, consumer: &str) -> Result<(), String> {
        let now = iso8601_now();
        self.connection
            .execute(
                "UPDATE consumer_status SET state=CASE WHEN state='active' THEN 'disconnected' ELSE state END, updated_at=?2 WHERE name=?1",
                params![consumer, now],
            )
            .map_err(|error| error.to_string())?;
        Ok(())
    }

    pub fn record_dead_letter(&self, input: &DeadLetterInput) -> Result<u64, String> {
        if input.consumer.is_empty() || input.consumer.len() > 120 {
            return Err("Use a consumer name from 1 to 120 bytes.".into());
        }
        let now = iso8601_now();
        let error_text: String = input.error.chars().take(1000).collect();
        let event_json = serde_json::to_string(&input.event).map_err(|error| error.to_string())?;
        self.connection
            .execute(
                "INSERT INTO consumer_dead_letters(
                    consumer, cursor, event_id, document, kind, request_id,
                    attempts, error, failed_at, event_json
                 ) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10)",
                params![
                    input.consumer,
                    input.cursor,
                    input.event_id.to_string(),
                    input.document_id.to_string(),
                    input.kind,
                    input.request_id.map(|id| id.to_string()),
                    input.attempts,
                    error_text,
                    now,
                    event_json,
                ],
            )
            .map_err(|error| error.to_string())?;
        let id = self.connection.last_insert_rowid() as u64;
        self.connection
            .execute(
                "UPDATE consumer_status SET dead_letters = dead_letters + 1, updated_at=?2 WHERE name=?1",
                params![input.consumer, now],
            )
            .map_err(|error| error.to_string())?;
        Ok(id)
    }

    pub fn dead_letters(&self, consumer: Option<&str>, limit: u32) -> Result<Vec<DeadLetterRecord>, String> {
        let limit = limit.clamp(1, 200);
        let mut statement = self
            .connection
            .prepare(
                "SELECT id, consumer, cursor, event_id, document, kind, request_id, attempts, error, failed_at, event_json
                 FROM consumer_dead_letters
                 WHERE (?1 IS NULL OR consumer=?1)
                 ORDER BY id DESC
                 LIMIT ?2",
            )
            .map_err(|error| error.to_string())?;
        let rows = statement
            .query_map(params![consumer, limit], |row| {
                Ok((
                    row.get::<_, u64>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, u64>(2)?,
                    row.get::<_, String>(3)?,
                    row.get::<_, String>(4)?,
                    row.get::<_, String>(5)?,
                    row.get::<_, Option<String>>(6)?,
                    row.get::<_, u32>(7)?,
                    row.get::<_, String>(8)?,
                    row.get::<_, String>(9)?,
                    row.get::<_, String>(10)?,
                ))
            })
            .map_err(|error| error.to_string())?;
        let mut records = Vec::new();
        for row in rows {
            let (id, consumer, cursor, event_id, document, kind, request_id, attempts, error, failed_at, event_json) =
                row.map_err(|error| error.to_string())?;
            records.push(DeadLetterRecord {
                id,
                consumer,
                cursor,
                event_id: Uuid::parse_str(&event_id).map_err(|error| error.to_string())?,
                document_id: Uuid::parse_str(&document).map_err(|error| error.to_string())?,
                kind,
                request_id: request_id
                    .as_deref()
                    .map(Uuid::parse_str)
                    .transpose()
                    .map_err(|error| error.to_string())?,
                attempts,
                error,
                failed_at,
                event: serde_json::from_str(&event_json).map_err(|error| error.to_string())?,
            });
        }
        Ok(records)
    }

    fn dead_letter_requests(&self, consumer: &str) -> Result<Vec<DeadLetterRequest>, String> {
        let mut statement = self
            .connection
            .prepare(
                "SELECT request_id, attempts, error
                 FROM consumer_dead_letters
                 WHERE id IN (
                    SELECT MAX(id) FROM consumer_dead_letters
                    WHERE consumer=?1 AND request_id IS NOT NULL
                    GROUP BY request_id
                 )
                 ORDER BY id DESC",
            )
            .map_err(|error| error.to_string())?;
        let rows = statement
            .query_map([consumer], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, u32>(1)?,
                    row.get::<_, String>(2)?,
                ))
            })
            .map_err(|error| error.to_string())?;
        rows.map(|row| {
            let (request_id, attempts, error) = row.map_err(|error| error.to_string())?;
            Ok(DeadLetterRequest {
                request_id: Uuid::parse_str(&request_id).map_err(|error| error.to_string())?,
                attempts,
                error,
            })
        })
        .collect()
    }

    pub fn consumer_statuses(&self, active: &HashSet<String>) -> Result<Vec<ConsumerStatus>, String> {
        let mut statement = self
            .connection
            .prepare(
                "SELECT name, target, document, kinds, state, last_cursor, failed_cursor,
                        failed_event_id, failed_event_kind, failed_request_id, attempts,
                        error, dead_letters, updated_at, last_seen_at
                 FROM consumer_status
                 ORDER BY updated_at DESC, name ASC",
            )
            .map_err(|error| error.to_string())?;
        let rows = statement
            .query_map([], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, Option<String>>(2)?,
                    row.get::<_, String>(3)?,
                    row.get::<_, String>(4)?,
                    row.get::<_, u64>(5)?,
                    row.get::<_, Option<u64>>(6)?,
                    row.get::<_, Option<String>>(7)?,
                    row.get::<_, Option<String>>(8)?,
                    row.get::<_, Option<String>>(9)?,
                    row.get::<_, u32>(10)?,
                    row.get::<_, Option<String>>(11)?,
                    row.get::<_, u64>(12)?,
                    row.get::<_, String>(13)?,
                    row.get::<_, String>(14)?,
                ))
            })
            .map_err(|error| error.to_string())?;
        let mut results = Vec::new();
        for row in rows {
            let (
                name,
                target,
                document,
                kinds_json,
                state,
                last_cursor,
                failed_cursor,
                failed_event_id,
                failed_event_kind,
                failed_request_id,
                attempts,
                error,
                dead_letters,
                updated_at,
                last_seen_at,
            ) = row.map_err(|error| error.to_string())?;
            let connected = active.contains(&name);
            let kinds = if kinds_json.is_empty() {
                Vec::new()
            } else {
                serde_json::from_str(&kinds_json).unwrap_or_default()
            };
            let effective_state = if !connected && state == "active" {
                "disconnected".into()
            } else {
                state
            };
            results.push(ConsumerStatus {
                dead_letter_requests: self.dead_letter_requests(&name)?,
                name,
                target,
                document_id: document
                    .as_deref()
                    .map(Uuid::parse_str)
                    .transpose()
                    .map_err(|error| error.to_string())?,
                kinds,
                connected,
                state: effective_state,
                last_cursor,
                failed_cursor,
                failed_event_id: failed_event_id
                    .as_deref()
                    .map(Uuid::parse_str)
                    .transpose()
                    .map_err(|error| error.to_string())?,
                failed_event_kind,
                failed_request_id: failed_request_id
                    .as_deref()
                    .map(Uuid::parse_str)
                    .transpose()
                    .map_err(|error| error.to_string())?,
                attempts,
                error,
                dead_letters,
                updated_at,
                last_seen_at,
            });
        }
        Ok(results)
    }

    fn consumer_status(
        &self,
        name: &str,
        connected: bool,
    ) -> Result<Option<ConsumerStatus>, String> {
        let mut active = HashSet::new();
        if connected {
            active.insert(name.to_owned());
        }
        Ok(self
            .consumer_statuses(&active)?
            .into_iter()
            .find(|status| status.name == name))
    }

    fn sync_consumer_activity(
        &self,
        update: &ConsumerStatusUpdate,
        error_text: Option<&str>,
        occurred_at: &str,
    ) -> Result<(), String> {
        let key = format!("hook:{}", update.consumer);
        let latest_cursor: u64 = self
            .connection
            .query_row("SELECT COALESCE(MAX(cursor),0) FROM events", [], |row| {
                row.get(0)
            })
            .map_err(|error| error.to_string())?;
        let cursor = update.failed_cursor.unwrap_or(latest_cursor).max(latest_cursor);
        let failing = matches!(update.state.as_str(), "retrying" | "failed")
            && error_text.is_some_and(|message| !message.is_empty());
        if !failing {
            self.connection
                .execute(
                    "UPDATE activities SET resolved=1, read=1 WHERE identity=?1",
                    [&key],
                )
                .map_err(|error| error.to_string())?;
            return Ok(());
        }
        let detail = error_text.unwrap_or_default().to_owned();
        let title = if update.state == "failed" {
            format!("Hook {} dead-lettered an event", update.consumer)
        } else {
            format!("Hook {} delivery failing", update.consumer)
        };
        let item = ActivityItem {
            key: key.clone(),
            document_id: update.document_id,
            thread_id: None,
            request_id: update.failed_request_id,
            context_thread_id: None,
            decision_id: None,
            message_id: None,
            kind: "delivery".into(),
            attention: true,
            title,
            detail,
            occurred_at: occurred_at.into(),
            cursor,
            read: false,
            resolved: false,
        };
        self.connection
            .execute(
                "INSERT INTO activities(identity,document,cursor,content,read,resolved)
                 VALUES(?1,?2,?3,?4,0,0)
                 ON CONFLICT(identity) DO UPDATE SET
                    document=excluded.document,
                    cursor=excluded.cursor,
                    content=excluded.content,
                    read=0,
                    resolved=0",
                params![
                    item.key,
                    item.document_id.map(|id| id.to_string()),
                    cursor,
                    serde_json::to_string(&item).map_err(|error| error.to_string())?,
                ],
            )
            .map_err(|error| error.to_string())?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn replay_deduplicates_events_and_preserves_consumer_checkpoints() {
        let directory = tempfile::tempdir().unwrap();
        let mut store = EventStore::open(directory.path()).unwrap();
        let event = EventInput {
            id: Uuid::new_v4(),
            document_id: Uuid::new_v4(),
            revision: 2,
            kind: "document.access_changed".into(),
            occurred_at: "2026-10-15T00:00:00Z".into(),
            payload: json!({"agentAccess":"edit"}),
        };
        store.append(&[event.clone(), event.clone()]).unwrap();
        let query = EventQuery {
            after: 0,
            document_id: Some(event.document_id),
            consumer: Some("fixture".into()),
            limit: 100,
        };
        let page = store.read(&query).unwrap();
        assert_eq!(page.events.len(), 1);
        store.acknowledge("fixture", page.next_cursor).unwrap();
        drop(store);
        let mut store = EventStore::open(directory.path()).unwrap();
        assert!(store.read(&query).unwrap().events.is_empty());
        let mut conflicting = event;
        conflicting.payload = json!({"different":true});
        assert!(store.append(&[conflicting]).is_err());
        assert!(store.acknowledge("fixture", 999).is_err());
    }
    #[test]
    fn delivery_receipts_preserve_uncertainty_and_completed_sends() {
        let directory = tempfile::tempdir().unwrap();
        let store = EventStore::open(directory.path()).unwrap();
        assert_eq!(store.begin_delivery("fixture").unwrap(), "new");
        assert_eq!(store.begin_delivery("fixture").unwrap(), "started");
        store.finish_delivery("fixture", "unstarted").unwrap();
        assert_eq!(store.begin_delivery("fixture").unwrap(), "new");
        store.finish_delivery("fixture", "queued").unwrap();
        drop(store);
        let store = EventStore::open(directory.path()).unwrap();
        assert_eq!(store.begin_delivery("fixture").unwrap(), "queued");
    }

    #[test]
    fn consumer_status_and_dead_letters_surface_and_clear_activity() {
        let directory = tempfile::tempdir().unwrap();
        let store = EventStore::open(directory.path()).unwrap();
        let document_id = Uuid::new_v4();
        let request_id = Uuid::new_v4();
        let event_id = Uuid::new_v4();
        let mut active = HashSet::new();
        active.insert("t3-relay".to_owned());

        let failing = store
            .update_consumer_status(
                &ConsumerStatusUpdate {
                    consumer: "t3-relay".into(),
                    target: "webhook:https://relay.example.test".into(),
                    document_id: Some(document_id),
                    kinds: vec!["request.created".into()],
                    state: "retrying".into(),
                    last_cursor: 4,
                    failed_cursor: Some(5),
                    failed_event_id: Some(event_id),
                    failed_event_kind: Some("request.created".into()),
                    failed_request_id: Some(request_id),
                    attempts: 3,
                    error: Some("Webhook returned HTTP 403: Forbidden".into()),
                },
                true,
            )
            .unwrap();
        assert!(failing.connected);
        assert_eq!(failing.state, "retrying");
        assert_eq!(failing.attempts, 3);
        assert_eq!(failing.failed_request_id, Some(request_id));

        let activity = store
            .read_activity(&crate::activity::ActivityQuery {
                document_ids: Some(vec![document_id]),
                before_cursor: None,
                before_key: None,
            })
            .unwrap();
        assert_eq!(activity.attention, 1);
        assert!(activity.pending[0].detail.contains("HTTP 403"));

        let dead_letter_id = store
            .record_dead_letter(&DeadLetterInput {
                consumer: "t3-relay".into(),
                cursor: 5,
                event_id,
                document_id,
                kind: "request.created".into(),
                request_id: Some(request_id),
                attempts: 4,
                error: "Webhook returned HTTP 403: Forbidden".into(),
                event: json!({"cursor": 5, "kind": "request.created"}),
            })
            .unwrap();
        assert!(dead_letter_id > 0);
        let dead_letters = store.dead_letters(Some("t3-relay"), 10).unwrap();
        assert_eq!(dead_letters.len(), 1);
        assert_eq!(dead_letters[0].attempts, 4);

        let recovered = store
            .update_consumer_status(
                &ConsumerStatusUpdate {
                    consumer: "t3-relay".into(),
                    target: "webhook:https://relay.example.test".into(),
                    document_id: Some(document_id),
                    kinds: vec!["request.created".into()],
                    state: "active".into(),
                    last_cursor: 6,
                    failed_cursor: None,
                    failed_event_id: None,
                    failed_event_kind: None,
                    failed_request_id: None,
                    attempts: 0,
                    error: None,
                },
                true,
            )
            .unwrap();
        assert_eq!(recovered.state, "active");
        assert_eq!(recovered.dead_letters, 1);
        assert_eq!(recovered.error, None);
        assert_eq!(
            recovered.dead_letter_requests,
            vec![DeadLetterRequest {
                request_id,
                attempts: 4,
                error: "Webhook returned HTTP 403: Forbidden".into(),
            }]
        );

        let cleared_activity = store
            .read_activity(&crate::activity::ActivityQuery {
                document_ids: Some(vec![document_id]),
                before_cursor: None,
                before_key: None,
            })
            .unwrap();
        assert_eq!(cleared_activity.attention, 0);

        store.mark_consumer_disconnected("t3-relay").unwrap();
        let listed = store.consumer_statuses(&HashSet::new()).unwrap();
        assert_eq!(listed.len(), 1);
        assert!(!listed[0].connected);
        assert_eq!(listed[0].state, "disconnected");
    }
}
