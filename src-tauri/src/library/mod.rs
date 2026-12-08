//! 书库数据层:SQLite 打开、schema 版本与迁移。

pub mod error;
pub mod migrate;
pub mod open;
pub mod schema;

pub use error::LibraryError;
pub use migrate::{init_schema, migrate_v7_to_v8};
pub use open::open_library;
pub use schema::{SCHEMA_VERSION, create_schema};
