# KNUE Calendar Tools

한국교원대학교의 학사일정과 공지사항을 캘린더로 제공하는 두 앱을 관리합니다. 각 앱은 Cloudflare Workers에 독립적으로 배포합니다.

| 앱 | 데이터 출처 | 주요 기능 |
| --- | --- | --- |
| [학사일정 캘린더](apps/ics-calendar/) | 한국교원대학교 공식 학사일정 | 기존 주소로 ICS 구독 제공, `/status.json`에서 캐시 상태 확인 |
| [공지사항 수집기](apps/event-harvester/) | 한국교원대학교 공지사항 RSS | Google Calendar에 일정 등록, 설정 시 Telegram 알림 전송 |

학사일정은 ICS 요청이 들어오면 캐시 상태에 따라 갱신합니다. 공지사항 수집기는 운영 환경에서 15분마다 실행되며, 스테이징에서는 자동 실행되지 않습니다.

각 앱은 `package-lock.json`, `cloudflare.config.ts`, CI 워크플로를 따로 관리합니다. Node.js 22.19.0 이상에서 작업할 앱의 디렉터리로 이동한 뒤 `npm ci`로 의존성을 설치합니다. `npm test`로 테스트를 실행하고 `npm run build`로 배포 없이 빌드를 검증합니다. 두 앱의 npm 스크립트는 각 앱에 설치된 Cloudflare CLI(`cf`)를 사용합니다.

## 운영 배포

Cloudflare Workers Builds는 GitHub CI와 별도로 `main`의 변경 경로를 확인합니다. [공지사항 수집기](apps/event-harvester/docs/runbook.md#production-deployment)는 `apps/event-harvester/*`, [학사일정 캘린더](apps/ics-calendar/README.md#production-deployment)는 `apps/ics-calendar/*`가 바뀌면 각각 해당 앱 디렉터리에서 검증한 뒤 자체 운영 Worker에 배포합니다.

자동 배포 대상에서 미리보기와 스테이징은 제외합니다. 복구와 롤백은 수동으로 진행하며, 데이터 이전은 별도 승인을 받은 뒤 수동으로 실행합니다.

스테이징 설정, 스냅샷 가져오기, 운영 전환 절차는 [수집기 운영 가이드](apps/event-harvester/docs/runbook.md)를 참고하세요. 두 앱을 Cloudflare Workers로 이전한 배경은 [이전 설계 문서](docs/design/knue-calendar-workers.md)에 정리했습니다.
