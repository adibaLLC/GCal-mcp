import { getAuthenticatedClient } from './src/auth/client.js';
import { google } from 'googleapis';
import fs from 'fs';
import path from 'path';

// Parse .env manually
const envPath = path.resolve('.env');
if (fs.existsSync(envPath)) {
  const envConfig = fs.readFileSync(envPath, 'utf-8').split('\n');
  for (const line of envConfig) {
    if (line.trim() && !line.startsWith('#')) {
      const parts = line.split('=');
      const key = parts[0].trim();
      const val = parts.slice(1).join('=').trim().replace(/^"|"$/g, '').replace(/^'|'$/g, '');
      if (key && val) {
        process.env[key] = val;
      }
    }
  }
}

async function test() {
  try {
    const rowId = "1"; // Dentist ID
    
    // Auth client uses context sometimes? Wait, client.ts takes rowId directly.
    const client = await getAuthenticatedClient(rowId);
    
    const calendar = google.calendar({ version: 'v3', auth: client });
    const response = await calendar.calendarList.list();
    
    console.log("✅ AUTH SUCCESSFUL! Connected to Google Calendar.");
    console.log("Calendars found:", response.data.items?.length);
    console.log("First calendar:", response.data.items?.[0]?.summary);
  } catch (err) {
    console.error("❌ AUTH FAILED:", err.message);
  }
}

test();
