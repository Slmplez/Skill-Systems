---
name: angular-state-management
description: Set up global state management in Angular applications.
---

# Angular state management

1. List which views need to read or update each piece of state.
2. Expose shared signals through an injectable service. Keep derived values in computed signals.
3. Test that one update reaches both views and that a reset clears stale values.
