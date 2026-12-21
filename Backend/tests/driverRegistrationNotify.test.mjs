/**
 * A new delivery partner or vendor registers → admins hear about it everywhere:
 *   - Firebase push to every active admin (with a link to the join-request page)
 *   - a live "new_delivery_partner" event in the admin socket room (open panels refresh the bell + sidebar at once)
 *   - the red count on "New Join Request" (sidebar badges) and the entry in the navbar bell (join-requests list)
 * No network: Firebase calls are answered by a stubbed fetch.
 *
 * Needs a LOCAL MongoDB:   AMENDMENT_TEST_MONGO_URI=mongodb://127.0.0.1:27017 node --test --test-force-exit tests/driverRegistrationNotify.test.mjs
 */
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import crypto from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { connect, disconnect, models } from './helpers/amendmentFixtures.mjs';

// Uploaded documents go to a temp folder (never to Cloudinary). Read when the app modules are first imported.
const uploadDir = fs.mkdtempSync(path.join(os.tmpdir(), 'reg-notify-'));
process.env.UPLOAD_DRIVER = 'local';
process.env.UPLOAD_DIR = uploadDir;
process.env.UPLOAD_PUBLIC_URL = 'https://api.example.test/uploads';

let m, server, port, fcmCalls = [];
const realFetch = globalThis.fetch;

before(async () => {
    await connect('driver_registration_notify_test');
    m = await models();
    // A throwaway service account so the push code signs its token locally; fetch below never leaves the machine.
    const { privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
    process.env.FIREBASE_SERVICE_ACCOUNT = JSON.stringify({ project_id: 'test-project', client_email: 'push@test-project.iam.gserviceaccount.com', private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }) });
    globalThis.fetch = async (url, init = {}) => {
        const u = String(url);
        if (u.includes('oauth2')) return new Response(JSON.stringify({ access_token: 'test-access', expires_in: 3600 }), { status: 200 });
        if (u.includes('fcm.googleapis.com')) {
            fcmCalls.push(JSON.parse(init.body).message);
            return new Response(JSON.stringify({ name: 'projects/test-project/messages/1' }), { status: 200 });
        }
        return realFetch(url, init);
    };
    server = http.createServer();
    const { initSocket } = await import('../src/config/socket.js');
    await initSocket(server);
    await new Promise((resolve) => server.listen(0, resolve));
    port = server.address().port;
});

after(async () => {
    globalThis.fetch = realFetch;
    (await import('../src/config/socket.js')).getIO()?.close();
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(uploadDir, { recursive: true, force: true });
    await disconnect();
});

test('a new driver registration reaches admins by push, by socket, in the sidebar count and in the bell list', async () => {
    const admin = await m.FoodAdmin.create({ email: `ops${Date.now()}@example.com`, password: 'Secret123!', adminRole: 'SUPER_ADMIN', name: 'Ops', isActive: true, fcmTokens: ['admin-browser-token-1234567890'] });
    await m.FoodAdmin.create({ email: `off${Date.now()}@example.com`, password: 'Secret123!', adminRole: 'SUPER_ADMIN', name: 'Gone', isActive: false, fcmTokens: ['inactive-admin-token-1234567890'] });

    // The admin panel's socket (same handshake as AdminNavbar).
    const { signAccessToken } = await import('../src/core/auth/token.util.js');
    const { io: connectClient } = await import('../../Frontend/node_modules/socket.io-client/build/esm/index.js');
    const client = connectClient(`http://localhost:${port}`, { transports: ['websocket'], auth: { token: signAccessToken({ userId: String(admin._id), role: 'ADMIN' }) } });
    await new Promise((resolve, reject) => { client.on('connect', resolve); client.on('connect_error', reject); });
    await new Promise((r) => setTimeout(r, 100)); // room join happens right after connect
    const live = new Promise((resolve) => client.on('new_delivery_partner', resolve));

    const svc = await import('../src/modules/food/delivery/services/delivery.service.js');
    const partner = await svc.registerDeliveryPartner({ name: 'Piotr Nowak', phone: '+48600111222', countryCode: '+48', address: 'Prosta 1', city: 'Warsaw', state: 'MZ', vehicleType: 'bike', vehicleNumber: 'WX1234' }, {});
    assert.equal(partner.status, 'pending');

    const event = await Promise.race([live, new Promise((_, reject) => setTimeout(() => reject(new Error('no socket event')), 3000))]);
    assert.equal(event.name, 'Piotr Nowak');
    client.close();

    // Push is fire-and-forget: give it a moment.
    for (let i = 0; i < 30 && !fcmCalls.length; i++) await new Promise((r) => setTimeout(r, 100));
    assert.equal(fcmCalls.length, 1, 'one push, to the active admin only');
    assert.equal(fcmCalls[0].token, 'admin-browser-token-1234567890');
    assert.match(fcmCalls[0].notification.title, /New Delivery Partner Registration/);
    assert.match(fcmCalls[0].notification.body, /Piotr Nowak/);
    assert.equal(fcmCalls[0].data.link, '/admin/food/delivery-partners/join-request');

    const admin2 = await import('../src/modules/food/admin/services/admin.service.js');
    const badges = await admin2.getSidebarBadges();
    assert.equal(badges.deliveryPartners, 1, 'red count on "New Join Request"');
    const { requests } = await admin2.getDeliveryJoinRequests({});
    assert.equal(requests.length, 1);
    assert.equal(requests[0].name, 'Piotr Nowak');
    assert.ok(requests[0].createdAt, 'the bell shows when it arrived');
});

test('a new vendor registration (e.g. catering) reaches admins the same way', async () => {
    fcmCalls = [];
    const admin = await m.FoodAdmin.findOne({ isActive: true });
    const { signAccessToken } = await import('../src/core/auth/token.util.js');
    const { io: connectClient } = await import('../../Frontend/node_modules/socket.io-client/build/esm/index.js');
    const client = connectClient(`http://localhost:${port}`, { transports: ['websocket'], auth: { token: signAccessToken({ userId: String(admin._id), role: 'ADMIN' }) } });
    await new Promise((resolve, reject) => { client.on('connect', resolve); client.on('connect_error', reject); });
    await new Promise((r) => setTimeout(r, 100));
    const live = new Promise((resolve) => client.on('new_vendor_registration', resolve));
    try {
        const svc = await import('../src/modules/food/restaurant/services/restaurant.service.js');
        const licence = { buffer: Buffer.from('%PDF-1.4 test licence'), originalname: 'licence.pdf', mimetype: 'application/pdf' };
        const zone = await m.FoodZone.create({ name: 'Warsaw Centre', country: 'Poland', coordinates: [{ latitude: 52.15, longitude: 20.93 }, { latitude: 52.15, longitude: 21.09 }, { latitude: 52.31, longitude: 21.09 }, { latitude: 52.31, longitude: 20.93 }] });
        const vendor = await svc.registerRestaurant({
            restaurantName: 'Wesele Catering', ownerName: 'Ewa', ownerPhone: '+48600333444', primaryContactNumber: '+48600333444', city: 'Warsaw',
            vendorType: 'catering', cuisines: 'Polish', openDays: 'Mon,Tue', zoneId: String(zone._id), latitude: '52.2297', longitude: '21.0122', formattedAddress: 'Marszałkowska 1, Warsaw',
            vatNumber: '526-025-02-74', accountNumber: 'PL61 1090 1014 0000 0712 1981 2874'
        }, { foodLicence: [licence] });
        assert.equal(vendor.status, 'pending');
        assert.equal(vendor.vatNumber, 'PL5260250274', 'stored cleaned, with the country prefix');
        assert.equal(vendor.accountNumber, 'PL61109010140000071219812874');

        const event = await Promise.race([live, new Promise((_, reject) => setTimeout(() => reject(new Error('no socket event')), 3000))]);
        assert.equal(event.restaurantName, 'Wesele Catering');
        assert.equal(event.vendorType, 'catering');
    } finally {
        client.close();
    }

    for (let i = 0; i < 30 && !fcmCalls.length; i++) await new Promise((r) => setTimeout(r, 100));
    assert.equal(fcmCalls.length, 1);
    assert.match(fcmCalls[0].notification.title, /New Vendor Registration/);
    assert.match(fcmCalls[0].notification.body, /catering "Wesele Catering"/);
    assert.equal(fcmCalls[0].data.link, '/admin/food/vendor-request');

    const adminSvc = await import('../src/modules/food/admin/services/admin.service.js');
    assert.equal((await adminSvc.getSidebarBadges()).restaurants, 1, 'red count on "Vendor Request"');
    const pending = await adminSvc.getPendingRestaurants();
    assert.ok(pending.some((r) => r.restaurantName === 'Wesele Catering' && r.status === 'pending' && r.createdAt), 'the bell list');
});
