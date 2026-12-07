# AWS deployment

Infrastructure definitions will be added after the local service boundaries stabilize. Target shape: containerized API and workers on ECS, managed PostgreSQL, managed Redis, and Amazon MQ or a RabbitMQ-compatible managed service. Add IAM, private networking, secrets, backups, alarms, and deployment/rollback procedures together; do not deploy with the local credentials in `.env.example`.
