// 提醒领域：时间模型、存储、迁移、调度与通知通道
pub mod migrate;
pub mod model;
pub mod notify;
pub mod scheduler;
pub mod store;

pub use model::{due_at, next_fire_at, preview_next, EveryNInner, Recurrence, ReminderItem};
pub use scheduler::start;
pub use store::{
    topic_matches_pattern, BusEventInput, BusEventQuery, BusEventRecord, ExpandedOccurrence,
    ReminderAct, ReminderPatch, ReminderPut, ReminderQuery, ReminderStore, ReminderView,
    UpsertOutcome, MAX_INGRESS_EVENTS, SETTINGS_TEST_CARD_ID,
};
