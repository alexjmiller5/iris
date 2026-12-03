import XCTest

@MainActor
func workspaceMenuItem(_ title: String, in app: XCUIApplication) -> XCUIElement? {
  let menu = app.menuButtons["workspace-menu"].firstMatch
  guard menu.waitForExistence(timeout: 3), menu.isHittable, menu.isEnabled else { return nil }
  menu.click()
  let item = app.menuItems[title].firstMatch
  return item.waitForExistence(timeout: 5) ? item : nil
}
