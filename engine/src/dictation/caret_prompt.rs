//! Linux stub for Hex's caret context prompt.
//!
//! v1 does not read text around the insertion point on Linux, so the section
//! is always empty and prompts stay byte-for-byte the same as without caret
//! context. The interface remains so the processor order matches Hex and a
//! future caller can supply caret context without reshaping the pipeline.

use crate::dictation::context::ContextSnapshot;
use crate::dictation::processor::Source;

/// The caret-context prompt section for this run. Always empty on Linux v1.
pub fn section(_context: &ContextSnapshot, _source: Source) -> String {
    String::new()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn linux_caret_section_is_empty_for_both_sources() {
        let context = ContextSnapshot::default();
        assert!(section(&context, Source::Dictation).is_empty());
        assert!(section(&context, Source::TypedText).is_empty());
    }
}
