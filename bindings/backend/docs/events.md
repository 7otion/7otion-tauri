# Events

An event is a `const` of type `Event<T>`, anywhere in the source:

```rust
use tauri_7otion_bindings::Event;

/// The progress of a running job.
pub const JOB_PROGRESS: Event<JobProgress> = Event::new("job-progress");
```

Rust sends it with `emit`, from an `AppHandle`, a window, a webview window or a
webview:

```rust
JOB_PROGRESS.emit(&app, JobProgress { job_id, fraction })?;
```

`emit` takes the payload's type and nothing else, so what Rust sends and what
the webview expects cannot drift. It needs the feature `event`.

The generator writes a listener in the file of the module that declares the
constant, named `on` and the event's name in PascalCase:

```ts
/** The progress of a running job. */
export function onJobProgress(handler: (payload: JobProgress) => void): Promise<UnlistenFn> {
	return listen<JobProgress>('job-progress', (event) => handler(event.payload));
}
```

A payload of `()` gives `handler: () => void`.

## Rules

- The name is written out as a string literal in `Event::new("…")`; a name
  computed any other way stops the build.
- Two events with one name stop the build.
- The payload is written to the webview, so it follows the rules of
  [Translation](translation.md) for a type written.
- Only a `const` is read. An `Event` built inside a function, or held in a
  `static`, gets no listener.
