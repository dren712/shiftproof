package com.shiftproof

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.Service
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import androidx.core.app.NotificationCompat
import java.util.Locale

class ShiftNotificationService : Service() {
    private val handler = Handler(Looper.getMainLooper())
    private var job = "Active shift"
    private var start = 0L

    private val updateNotification = object : Runnable {
        override fun run() {
            getSystemService(NotificationManager::class.java).notify(NOTIFICATION_ID, notification())
            handler.postDelayed(this, 1000)
        }
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val preferences = getSharedPreferences("shift", MODE_PRIVATE)
        job = intent?.getStringExtra(EXTRA_JOB) ?: preferences.getString("job", "Active shift") ?: "Active shift"
        start = intent?.getLongExtra(EXTRA_START, 0L)?.takeIf { it > 0L } ?: preferences.getLong("start", 0L)
        if (start <= 0L || preferences.getLong("end", 0L) > 0L) {
            stopSelf()
            return START_NOT_STICKY
        }
        createChannel()
        val notification = notification()
        if (Build.VERSION.SDK_INT >= 34) {
            startForeground(
                NOTIFICATION_ID,
                notification,
                ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE,
            )
        } else {
            startForeground(NOTIFICATION_ID, notification)
        }
        handler.removeCallbacks(updateNotification)
        handler.post(updateNotification)
        return START_STICKY
    }

    override fun onDestroy() {
        handler.removeCallbacks(updateNotification)
        super.onDestroy()
    }

    override fun onBind(intent: Intent?): IBinder? = null

    private fun notification(): Notification {
        val elapsed = (System.currentTimeMillis() / 1000 - start).coerceAtLeast(0)
        val clock = String.format(Locale.US, "%02d:%02d:%02d", elapsed / 3600, elapsed / 60 % 60, elapsed % 60)
        return NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(android.R.drawable.ic_lock_idle_alarm)
            .setContentTitle(job)
            .setContentText("On the clock · $clock")
            .setCategory(NotificationCompat.CATEGORY_SERVICE)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setShowWhen(false)
            .build()
    }

    private fun createChannel() {
        if (Build.VERSION.SDK_INT >= 26) {
            getSystemService(NotificationManager::class.java).createNotificationChannel(
                NotificationChannel(CHANNEL_ID, "Active shift", NotificationManager.IMPORTANCE_LOW),
            )
        }
    }

    companion object {
        const val EXTRA_JOB = "com.shiftproof.SHIFT_JOB"
        const val EXTRA_START = "com.shiftproof.SHIFT_START"
        private const val CHANNEL_ID = "active_shift"
        private const val NOTIFICATION_ID = 101
    }
}
