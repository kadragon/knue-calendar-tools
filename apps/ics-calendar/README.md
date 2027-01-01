# KNUE ICS Calendar Worker

A robust Cloudflare Worker that automatically parses the academic calendar from Korea National University of Education (KNUE) and converts it into RFC 5545-compliant ICS format for seamless calendar application integration.

## ✨ Features

- **Automatic Calendar Parsing**: Extracts academic events from the official KNUE website
- **RFC 5545 Compliant**: Generates ICS files compatible with all major calendar applications
- **Smart Event Processing**:
  - Filters out holidays and makeup classes (수업보강)
  - Handles long events by splitting them into start/end markers
  - Sanitizes event titles for better compatibility
- **Robust Error Handling**: Serves the last stored calendar when regeneration fails
- **Efficient Caching**: ETag-based HTTP caching for optimal performance
- **Automated Testing**: Parser, cache and Worker tests
- **On-demand updates**: Calendar requests trigger regeneration when the edge cache misses and KV has no fresh copy

## 🚀 Quick Start

### Prerequisites

- Node.js 22.19.0 or newer and npm
- Cloudflare account with Workers enabled
- Basic familiarity with Cloudflare Workers and KV

### Installation

1. **Clone and setup:**

   ```bash
   git clone https://github.com/kadragon/knue-calendar-tools.git
   cd knue-calendar-tools/apps/ics-calendar
   npm ci
   ```

2. **Verify the KV binding and build**
   - `cloudflare.config.ts` binds `KNUE_CAL_KV` to the existing namespace.
     For a separate installation, set your own namespace ID in `bindings.kv({ id: "YOUR_KV_NAMESPACE_ID" })`.
   - Run `npm run build` for a deployment dry run using the project-local Cloudflare CLI.
     Check the Worker name and KV ID before deploying.

### Production deployment

Cloudflare Workers Builds watches `apps/ics-calendar/*` on `main` independently of
GitHub CI. From `apps/ics-calendar` it runs `npm ci`, `npm run lint`, `npm run typecheck`,
`npm test` and `npm run build` on Node.js 22. If all checks pass, the pinned
local CLI runs `cf deploy --no-provision` for the ICS production Worker only.
The pipeline skips previews, staging and migrations. Obtain explicit approval before
manually migrating KV data.

Before manual recovery or rollback, pause automatic deployments for the ICS
Worker and wait for pending builds to finish. Check out a known-good revision, verify the
KV binding and repeat the checks above from `apps/ics-calendar`. Run
`npm run deploy -- --no-provision` and check `/status.json`. Rolling back
the Worker does not restore previous KV contents. Resume automatic deployments
only after verifying the cache and merging the fix or revert into `main`.

### Local Development

Start the development server:

```bash
npm run dev
```

Access endpoints:

- Calendar: `http://localhost:8787/events.ics`
- Cache status: `http://localhost:8787/status.json` — read-only, `Cache-Control: no-store`.
  Reports the KV calendar's `updatedAt`, `ageSeconds`, `checkedAt`, and a `status` of
  `fresh` (younger than the KV TTL), `stale`, `missing` (no cached calendar), or `unknown`
  (missing/invalid/future timestamp or KV error). It never fetches the source site or
  regenerates; a stale status is not proof of an outage, and it says nothing about edge-cached
  or subscriber-side copies.

## 📅 Calendar Subscription

Replace `your-worker-domain.workers.dev` with your actual Worker URL:

### Apple Calendar (iOS/macOS)

1. Settings → Calendar → Accounts → Add Account → Other
2. Add Subscribed Calendar
3. URL: `https://your-worker-domain.workers.dev/events.ics`

### Google Calendar

1. Google Calendar → Other calendars (+) → From URL
2. URL: `https://your-worker-domain.workers.dev/events.ics`

### Outlook

1. Calendar → Add calendar → Subscribe from web
2. URL: `https://your-worker-domain.workers.dev/events.ics`

## 🛠️ Configuration

### When the calendar refreshes

A request for `/events.ics` checks the edge cache first. On a miss, the Worker
reads the `latest` entry in KV. If that copy is missing or has reached its
freshness limit, the Worker fetches both academic years and rebuilds the calendar.
There is no scheduled refresh or endpoint to force one.

[Cache settings](src/constants.ts) use seconds. Both default to 86,400 seconds
(24 hours) and apply independently.

- `CACHE_CONFIG.kvTtl` measures freshness from the KV entry's `updatedAt` timestamp.
  The Worker keeps the old calendar available if regeneration fails.
- `CACHE_CONFIG.maxAge` sets the HTTP cache lifetime when the Worker serves a
  fresh calendar, including one read from KV. An edge copy can therefore outlast
  the KV freshness window.

If regeneration fails, the Worker serves the stored calendar with a 60-second
HTTP cache lifetime. If there is no stored copy, it returns HTTP 503.

## 🧪 Testing

Run the comprehensive test suite:

```bash
npm test                    # Run all tests
npm run test:watch          # Watch mode
npm test -- --coverage     # With coverage report
```

Test categories:

- **Unit Tests**: Individual function testing
- **Integration Tests**: End-to-end worker functionality
- **Parser Tests**: Academic calendar parsing logic
- **Utility Tests**: ETag generation, logging

## 📁 Project Structure

```text
src/
├── index.ts              # Main worker entry point
├── latest-calendar.ts    # KV cache, regeneration, and stale fallback
├── parser.ts             # KNUE website parsing logic
├── types.ts              # TypeScript type definitions
├── constants.ts          # Configuration constants
└── utils/
    ├── calendar.ts       # ICS generation utilities
    ├── etag.ts          # ETag generation for caching
    └── logger.ts        # Structured logging

tests/
├── index.test.ts         # Main worker tests
├── parser.test.ts        # Parser functionality tests
├── constants.test.ts     # Constants validation tests
├── helpers/
│   └── mocks.ts         # Test utilities and mocks
└── utils/
    ├── calendar.test.ts  # Calendar generation tests
    ├── etag.test.ts     # ETag utility tests
    └── logger.test.ts   # Logger functionality tests
```

## 🔧 Architecture Details

### Event Processing Pipeline

1. **Fetch**: Retrieve HTML from KNUE academic calendar
2. **Parse**: Extract event data from the calendar tables
3. **Filter**: Remove holidays and maintenance events
4. **Sanitize**: Clean titles for ICS compliance
5. **Transform**: Convert to RFC 5545 format
6. **Cache**: Store in Cloudflare KV with ETag

### Error Handling

- **Graceful Degradation**: Preserve existing calendar on errors
- **Comprehensive Logging**: Structured error reporting

### Performance Optimizations

- **HTTP Caching**: ETag-based conditional requests
- **KV Storage**: Fast edge-cached calendar delivery
- **Minimal Dependencies**: Lightweight runtime footprint
- **Academic Year Logic**: Smart date parsing for cross-year events

## 🚨 Troubleshooting

### Common Issues

**Calendar not updating:**

1. Check `/status.json` for the age of the KV copy. This check does not refresh it.
2. Request `/events.ics` and inspect `Cache-Control`, `Last-Modified` and `ETag`.
   An edge cache hit skips the KV check, even when the KV copy is stale.
3. Check the Worker logs for cache hits, failed source requests and stale
   fallback responses. An unchanged calendar keeps its ETag after regeneration.

**Events missing or incorrect:**

- Search the Worker logs for `INVALID_START_DATE`. Regeneration logs one warning per
  academic year with the number of annual-table rows skipped for an unreadable start date.
  No warning does not prove that every source event was published.
- KNUE website structure may have changed
- Update the table classes in `PARSER_CONFIG` (`src/constants.ts`)
- Check holiday filtering logic

**Performance issues:**

- Monitor KV usage and cache hit rates
- Consider increasing cache duration

## 🤝 Contributing

1. Fork the repository
2. Create a feature branch: `git checkout -b feature/amazing-feature`
3. Run tests: `npm test`
4. Commit changes: `git commit -m 'Add amazing feature'`
5. Push to branch: `git push origin feature/amazing-feature`
6. Open a Pull Request

### Development Guidelines

- Maintain 100% test coverage
- Follow TypeScript strict mode
- Use conventional commit messages
- Update documentation for new features

## 📄 License

This project is licensed under the MIT License - see the [LICENSE](LICENSE) file for details.

## 🙏 Acknowledgments

- Korea National University of Education for providing the academic calendar data
- Cloudflare Workers platform for serverless infrastructure
- The open-source community for excellent tooling and libraries

## 📞 Support

- **Issues and questions**: [GitHub Issues](https://github.com/kadragon/knue-calendar-tools/issues)
- **Security**: Report vulnerabilities privately via GitHub Security tab
