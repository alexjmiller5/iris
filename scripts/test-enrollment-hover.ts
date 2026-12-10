import { chromium, expect, type Locator } from '@playwright/test';

const origin = 'http://127.0.0.1:19615';
const browser = await chromium.launch({
	executablePath: process.env.IRIS_CHROME,
	headless: true
});

async function inspect(control: Locator) {
	return control.evaluate((element) => {
		const style = getComputedStyle(element);
		const surface = getComputedStyle(element.closest('dialog')!).backgroundColor;
		const canvas = document.createElement('canvas');
		canvas.width = canvas.height = 1;
		const context = canvas.getContext('2d')!;
		function paint(background: string, foreground: string) {
			context.clearRect(0, 0, 1, 1);
			context.fillStyle = background;
			context.fillRect(0, 0, 1, 1);
			context.fillStyle = foreground;
			context.fillRect(0, 0, 1, 1);
			return [...context.getImageData(0, 0, 1, 1).data].slice(0, 3);
		}
		function luminance(channels: number[]) {
			const linear = channels.map((channel) => {
				const value = channel / 255;
				return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
			});
			return linear[0] * 0.2126 + linear[1] * 0.7152 + linear[2] * 0.0722;
		}
		const bg = paint(surface, style.backgroundColor);
		const fg = paint('rgb(' + bg.join(',') + ')', style.color);
		const [light, dark] = [luminance(fg), luminance(bg)].sort((a, b) => b - a);
		return { contrast: (light + 0.05) / (dark + 0.05), background: bg.join(',') };
	});
}

try {
	for (const theme of ['dark', 'light'] as const) {
		const page = await browser.newPage({ colorScheme: theme, reducedMotion: 'reduce' });
		await page.route('https://hub.example.test/**', (route) => route.abort());
		await page.goto(origin + '/workspace');
		await page.locator('#workspace-sync').click();
		await page.locator('#workspace-sync-panel').getByRole('button', { name: 'Connect to a hub' }).click();
		const popup = page.getByRole('dialog', { name: 'Connect to a hub' });
		await popup.getByLabel('Hub address').fill('https://hub.example.test');
		await popup.getByText('Use a device token', { exact: true }).click();
		const connect = popup.getByRole('button', { name: 'Connect', exact: true });
		await expect(connect).toBeDisabled();
		await popup.getByLabel('Device token').fill('test-only-token');
		async function checkHover(control: Locator) {
			await page.mouse.move(0, 0);
			const label = (await control.innerText()).trim();
			const resting = await inspect(control);
			await control.hover();
			const hovered = await inspect(control);
			expect(hovered.contrast, `${theme}: ${label} hover text contrast`).toBeGreaterThanOrEqual(4.5);
			expect(hovered.background, `${theme}: ${label} has a visible hover state`).not.toBe(resting.background);
			await control.focus();
			await expect(control).toBeFocused();
		}
		const approve = popup.getByRole('button', { name: 'Approve this browser' });
		for (const control of [
			approve,
			connect,
			popup.getByRole('button', { name: 'Close' }),
			popup.getByText('Use a device token', { exact: true })
		]) await checkHover(control);
		await approve.click();
		const approvalLink = popup.getByRole('link', { name: 'Open approval page' });
		await expect(approvalLink).toBeVisible();
		await checkHover(approvalLink);
		await checkHover(popup.getByRole('button', { name: 'Cancel approval' }));
		await expect(approve).toBeDisabled();
		await expect(connect).toBeDisabled();
		await page.close();
	}
	console.log('Connection popup actions remain visible on hover in light and dark mode.');
} finally {
	await browser.close();
}
