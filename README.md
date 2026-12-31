# AmiKit — Gift kit builder & order management

A mobile-first web application designed around customizable gift boxes, rather than a traditional shopping cart. Customers choose a curated kit or build their own; the operations team manages the catalog, inventory and order lifecycle.

## What the application demonstrates

- Responsive storefront and interactive kit builder.
- Price calculation and product-variant availability as separate domain rules.
- Order submission and WhatsApp handoff; payment and delivery are arranged outside the website.
- Administrative APIs for catalog and order management, with authentication and session handling.
- Cloudflare-backed persistence, object storage and a separate expiration worker.
- Automated unit, worker and end-to-end tests.

## Architecture

```mermaid
flowchart LR
    U[Customer / administrator] --> F[Astro pages + React islands]
    F --> A[Cloudflare Pages Functions]
    A --> D[(D1 database)]
    A --> R[(R2 image storage)]
    W[Expiration worker] --> D
    F --> T[WhatsApp order handoff]
```

Business rules live in [src/domain/](src/domain/), separately from presentation and API layers. Database changes are versioned in [migrations/](migrations/).

| Layer | Technology |
| --- | --- |
| Frontend | Astro, React, TypeScript |
| API | Cloudflare Pages Functions |
| Persistence | Cloudflare D1, SQL migrations |
| Images | Cloudflare R2 |
| Quality | Vitest, Playwright, Astro type checking |
| Local development | Node.js 22, npm, Wrangler |

## Run locally

Requires Node.js 22 and npm. From the repository root:

```bash
npm ci
npm run dev:local
```

Open http://localhost:8789. The script builds the site, applies local migrations, loads demo data and starts the Pages development server. It does not deploy to Cloudflare or access production data.

## Quality checks

```bash
npm run typecheck
npm test
npm run build
npm run test:e2e
```

The repository includes [domain tests](src/domain/) and [worker and browser-based tests](test/).

## Further documentation

- [Product requirements](PRODUCT.md)
- [Design system](DESIGN.md)
- [Discovery and business rules](docs/discovery.md)
- [Cloudflare operations runbook](docs/runbooks/cloudflare-production.md)

## Scope

This is a continuing product development project. The local environment uses sample data; this README does not claim production traffic, online payments or customer metrics. Deployment instructions are separate from the local development workflow.
