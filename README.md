# Under Development Distributed-Notification-Service

cd ~/Desktop/"Distributed Notification Service"

for process in api email fanout push relay sms dlq
do
    gnome-terminal -- bash -c "cd '$HOME/Desktop/Distributed Notification Service' && node src/processes/$process.js; exec bash" &
done


Distributed Notification Service

An event-driven notification platform that moves delivery off the synchronous request path. The API accepts a request, persists it, and returns immediately. Workers deliver asynchronously with retries, idempotency, and dead-letter handling.

Stack: Node.js, Express, BullMQ, Redis, MongoDB, Docker, AWS EC2

Highlights
Metric	Result
Throughput	1,000+ notifications/min
API latency	800ms to <50ms (94% reduction)
Duplicate deliveries	0 across 10,000+ replayed jobs
Why this exists

Sending a notification inside the request cycle ties API latency to the slowest downstream provider and loses messages if the provider fails mid-request. This service decouples the two so that:

The API responds fast, regardless of provider speed.
Failures are retried, not dropped.
Retried or replayed jobs never produce duplicate deliveries.
Architecture
 Client
   |
   v
+-----------+   1. write notification + outbox event   +-----------+
|  API      | ---------------------------------------> |  MongoDB  |
|  (Express)|                                          |           |
+-----------+                                          +-----------+
                                                             |
                                          2. outbox relay polls unpublished events
                                                             v
                                                       +-----------+
                                                       |  BullMQ   |
                                                       |  (Redis)  |
                                                       +-----------+
                                                         |       |
                                          3. consume     |       | 5. retries exhausted
                                                         v       v
                                                  +----------+  +-----------------+
                                                  | Worker   |  | Dead-Letter     |
                                                  | (idempo- |  | Queue (DLQ)     |
                                                  |  tent)   |  +-----------------+
                                                  +----------+
                                                       |
                                          4. deliver   v
                                                +---------------+
                                                | Provider      |
                                                | (email/SMS/..)|
                                                +---------------+
Key design decisions
Problem	Approach	Why
Slow API under load	Queue-based async delivery (BullMQ + Redis)	API latency no longer depends on providers
DB write succeeds but publish fails (dual-write)	Transactional outbox pattern	Event is persisted atomically with the notification, then relayed to the queue
Duplicate deliveries on retry/replay	Idempotent consumers keyed by a unique notification ID	At-least-once delivery plus idempotency gives effectively-once behavior
Transient provider failures	Exponential-backoff retries	Avoids hammering a failing provider
Poison messages	Dead-letter queue	Failed jobs are isolated and inspectable instead of blocking the queue
Delivery guarantees
Queue delivery: at-least-once.
Effective behavior: exactly-once, achieved by idempotent consumers deduplicating on the notification ID.
Ordering: not guaranteed across notifications.
Getting started
Prerequisites
Node.js 18+
Docker and Docker Compose
Run locally
bash
git clone <repo-url>
cd <repo-name>
cp .env.example .env
docker compose up --build

This starts the API, worker, Redis, and MongoDB.

Environment variables
Variable	Description
PORT	API port
MONGO_URI	MongoDB connection string
REDIS_URL	Redis connection string
MAX_RETRIES	Max delivery attempts before moving to DLQ
BACKOFF_BASE_MS	Base delay for exponential backoff

Update this table to match your actual .env.example.

API

Replace with your actual routes.

Create a notification
http
POST /api/notifications
Content-Type: application/json

{
  "userId": "user_123",
  "channel": "email",
  "template": "welcome",
  "payload": { "name": "Saharsh" }
}

Response

json
{
  "id": "ntf_abc123",
  "status": "queued"
}
Get notification status
http
GET /api/notifications/:id

Statuses: queued, processing, delivered, failed.

Project structure

Adjust to match the repo.

.
|-- src/
|   |-- api/          # Express routes and controllers
|   |-- workers/      # BullMQ consumers
|   |-- outbox/       # Outbox relay
|   |-- models/       # MongoDB schemas
|   |-- config/       # Env and queue config
|-- docker-compose.yml
|-- Dockerfile
|-- README.md
Testing the guarantees

How the headline numbers were measured:

Throughput and latency: load test against the API (add tool, e.g. k6 or autocannon, and test parameters).
Zero duplicates: replayed 10,000+ jobs, including forced worker crashes and retries, then verified one delivery record per notification ID.

Add the exact commands or scripts used so the results are reproducible.

Deployment

Containerized with Docker and deployed on AWS EC2.

Known limitations and future work
No ordering guarantee across notifications.
Provider integrations are pluggable but currently limited (update with what you actually support).
Possible additions: per-user rate limiting, priority queues, delivery analytics dashboard.