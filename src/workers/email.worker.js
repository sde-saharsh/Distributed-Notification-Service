
import { Worker } from "bullmq";

import redisConnection from "../config/redis.js";
import Notification from "../models/notification.model.js";
import DeliveryLog from "../models/delivery-log.model.js";

import {
    updateNotificationStatus
} from "../modules/notifications/notification-status.service.js";

import { sendEmail } from "../providers/email.provider.js";
import { moveToDLQ } from "../services/dlq.service.js";

import { PROCESSING_TIMEOUT } from "../config/recovery.config.js";
import { startHeartbeat } from "../services/heartbeat.service.js";

const workerId = `email-worker-${process.pid}`;

const emailWorker = new Worker(
    "email-queue",

    async (job) => {
        console.log("Processing email job:", job.id);

        const { notificationId, recipientId } = job.data;

        const idempotencyKey = `${notificationId}:email`;

        const notification = await Notification.findById(notificationId);

        if (!notification) {
            throw new Error("Notification not found");
        }

        // Ensure DeliveryLog exists
        await DeliveryLog.updateOne(
            { notificationId, channel: "email" },
            {
                $setOnInsert: {
                    notificationId,
                    channel: "email",
                    status: "pending"
                }
            },
            { upsert: true }
        );

        // Atomically claim the delivery
        const claimedDelivery = await DeliveryLog.findOneAndUpdate(
            {
                notificationId,
                channel: "email",
                status: { $in: ["pending", "failed"] }
            },
            {
                $set: {
                    status: "processing",
                    processingAt: new Date(),
                    leaseExpiresAt: new Date(Date.now() + PROCESSING_TIMEOUT),
                    workerId,
                    error: null
                }
            },
            { returnDocument: "after" }
        );

        if (!claimedDelivery) {
            console.log(
                "Email already processing or delivered. Skipping:",
                job.id
            );

            return {
                success: true,
                skipped: true,
                reason: "Already processing or delivered"
            };
        }

        // Start heartbeat after successfully claiming delivery
        const stopHeartbeat = startHeartbeat(
            claimedDelivery._id,
            workerId
        );

        try {
            await updateNotificationStatus(notificationId);

            // TEMPORARY: Heartbeat testing delay. Remove after testing.
            await new Promise(resolve => setTimeout(resolve, 100000));

            const result = await sendEmail({
                recipientId,
                title: notification.title,
                message: notification.message,
                idempotencyKey
            });

            if (!result.success) {
                throw new Error("Email delivery failed");
            }

            // Mark delivery as sent only if this worker still owns it
            const updateResult = await DeliveryLog.updateOne(
                {
                    notificationId,
                    channel: "email",
                    status: "processing",
                    workerId
                },
                {
                    $set: {
                        status: "sent",
                        provider: result.provider,
                        error: null,
                        processingAt: null,
                        leaseExpiresAt: null,
                        workerId: null
                    }
                }
            );

            if (updateResult.modifiedCount === 0) {
                throw new Error("Email delivery lease ownership lost");
            }

            await updateNotificationStatus(notificationId);

            console.log("Email processed successfully:", job.id);

            return result;

        } catch (error) {
            console.log("Email attempt failed:", error.message);

            // Release the delivery only if this worker still owns it
            await DeliveryLog.updateOne(
                {
                    notificationId,
                    channel: "email",
                    status: "processing",
                    workerId
                },
                {
                    $set: {
                        status: "pending",
                        processingAt: null,
                        leaseExpiresAt: null,
                        workerId: null,
                        error: error.message
                    }
                }
            );

            await updateNotificationStatus(notificationId);

            throw error;

        } finally {
            stopHeartbeat();
        }
    },

    {
        connection: redisConnection,
        concurrency: 5
    }
);

// Job completed
emailWorker.on("completed", (job) => {
    console.log(`Email job ${job.id} completed`);
});

// Job failed
emailWorker.on("failed", async (job, error) => {
    if (!job) return;

    const maxAttempts = job.opts.attempts || 1;

    console.log("Email job failed:", job.id);
    console.log("Attempts made:", job.attemptsMade);
    console.log("Maximum attempts:", maxAttempts);
    console.log("Error:", error.message);

    if (job.attemptsMade < maxAttempts) {
        console.log("Retry pending...");
        return;
    }

    console.log("All retry attempts exhausted.");

    try {
        await moveToDLQ(job, error, "email");

        await DeliveryLog.updateOne(
            {
                notificationId: job.data.notificationId,
                channel: "email",
                status: { $in: ["pending", "failed"] }
            },
            {
                $set: {
                    status: "failed",
                    error: error.message,
                    processingAt: null,
                    leaseExpiresAt: null,
                    workerId: null
                }
            }
        );

        await updateNotificationStatus(job.data.notificationId);

    } catch (dlqError) {
        console.error(
            "Email DLQ processing failed:",
            dlqError.message
        );
    }
});

console.log("Email Worker started");

export default emailWorker;
