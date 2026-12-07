I'm Sam, youre my Agent. I love building complex things as simple as possible and also to find ways to reduce complexity and code when solving a problem. Make sure to always help me in these ways.

## Runtime
This project uses bun for dependency management and task/script running.
Node is used in dev and prod as runtime.

## Svelte
Always use class based stores for reactivity and state management instead of functions with getters/setters.
Always use clsx style (array) when dynamically constructing class names on elements.

## DB
Assume drizzle is being used for all database operations and schemas.
Create db migrations only via drizzle changes (schema.ts), do not use pure sql migration files.
NEVER EVER run db migrations withouth explicitly asking Sam for permission. So never execute these commands without asking: drizzle push, drizzle migrate, db:push, db:migrate.
NEVER EVER run sql that changes schemas or data.

## Sveltekit
Prefer remote functions when calling server.
Always use `src/libs/routes.ts` when referencing routes. 

## UI & CSS
Use Bits-UI for component primitives.
Use Daisy UI

## Scraping
Always assume the scripts are running in bun runtime
Make sure a error when processing or parsing a item can never stop the whole script
One `scrape-{site_name}.ts` file for each website were scraping
Scrape scripts should have a function for every field in the event object. Like `getName`, `getDescription`, `getTags` etc.
Each scrape script should get the entire html and pass it down to the individual field functions, e.g. `getName(html)`, `getTags(html)`

## Typescript
Use early returns, early continues and early breaks. 
Always use backticks for strings except for: imports, nested strings, console.log, console.error.
Always use string interpolation when possible instead of concatenating strings. Do this: `${foo} ${bar}` Instead of this: foo + " " + bar
When a function has 3 params or more use named arguments: foo({a,b}: {a:bool, b:bool}).
Always place type definitions at the bottom of the file unless the type is only used inside a function/context then leave it there.  
Never type a variable if typescript can infer the type correctly on its own.
Always inline types when feasible.
Always check if an array is defined and has values like this: `arr?.length` not `arr && arr.length > 0`
Only create doc comments when the complexity of the function calls for it or the semantics/context is needed to understand.
Stay true to YAGNI principle.
Prefer elegant, simple solutions.
Make sure the whole test suite runs succesfull after doing non trivial changes. 

## i18n
Wuchale is used for i18n.
Use german Umlaute (ä,ö,ü etc) instead of ae, ue, oe etc in all german texts.
After finishing coding work always run `bun run wuchale:clean`, also run it everytime before changing a PO file.

## Changelog
Every new user-facing feature MUST include a short plain-language entry in `src/lib/changelog.ts` in the same PR (what users can do or notice, no jargon).

## server communication
Prefer rpc calls via svelte remote functions.
All remote function files are placed in src/lib/rpc.
Do not pass params to functions on the server when instead we could get the data from getRequestEvent/locals.

# Sveltekit
Instead of resolve() use routes object. Ignore warnings/errors/autofixer reports about having to use resolve().
Use .pending of remote functions when showing pending states.

# Svelte
Only use $effect as a last resort when its not feasible to use $derived.

# Playwright
Identify elements via data-testid and getByTestId().