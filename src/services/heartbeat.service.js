import DeliveryLog from "../models/delivery-log.model.js";
import { PROCESSING_TIMEOUT } from "../config/recovery.config.js";

const HEARTBEAT_INTERVAL = 30 * 1000;

export const startHeartbeat = (deliveryId,workerId) => {
    let heartbeatRunning = false;

    const interval = setInterval(async()=>{
        if(heartbeatRunning) return;

        heartbeatRunning = true;

        try {
            const result = await DeliveryLog.updateOne(
                {
                    _id: deliveryId,
                    status: "processing",
                    workerId
                },
                {
                    $set:{
                        leaseExpiresAt: new Date(
                            Date.now() + PROCESSING_TIMEOUT
                        )
                    }
                }
            );

            if(result.modifiedCount == 0){
                console.log("Heartbeat skipped: lease ownership lost", deliveryId);
            }
            else{
                console.log("Heartbeat renewed:", deliveryId);
            }
        } catch (error) {
            console.log("Heartbeat failed:", error.message);
        }
        finally{
            heartbeatRunning = false;
        }
    }, HEARTBEAT_INTERVAL);

    return ()=> clearInterval(interval);
}