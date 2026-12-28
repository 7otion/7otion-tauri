//! The changes a file keeps of its recorded tables, step by step, in the file itself: what undo,
//! redo and going back to an earlier step are made of.

mod carried;
mod clash;
mod comparison;
mod item;
mod items;
mod kind;
mod log;
mod moves;
mod net;
mod outside;
mod plan;
mod planner;
mod pointer;
mod position;
mod recorded_row;
mod recorder;
mod remover;
mod rewrite;
mod row_change;
mod rows;
mod schema;
mod shape;
mod since;
mod steps;
mod teller;
#[cfg(test)]
mod tests;
mod text_rule;
mod watch;
mod written;

pub use recorded_row::RecordedRow;
pub use rewrite::ConvertRow;

pub(crate) use carried::Carried;
pub(crate) use clash::Keep;
pub(crate) use kind::Kind;
pub(crate) use log::{WRITTEN_PREFIX, differs, literal};
pub(crate) use moves::{Destination, Difference, Direction, Listed, Moved, Relations, end, moved};
pub(crate) use pointer::{OnDelete, Pointer};
pub(crate) use position::Position;
pub(crate) use recorder::Recorder;
pub(crate) use rewrite::Rewrite;
pub(crate) use rows::begin;
pub(crate) use schema::{NOT_MOVING, PREFIX, TABLES};
pub(crate) use shape::{Shape, Shapes};
pub(crate) use steps::Steps;
pub(crate) use teller::{Notice, Notify, Teller};
pub(crate) use text_rule::TextRule;
