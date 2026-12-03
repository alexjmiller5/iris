import XCTest

@MainActor
final class BulkRecordUITests: XCTestCase {
  func testTrashSelectedDuplicateAndRestoreSameRow() throws {
    continueAfterFailure = false
    let app = XCUIApplication()
    app.launchArguments = ["--demo", "-ApplePersistenceIgnoreState", "YES"]
    let profile = FileManager.default.temporaryDirectory.appendingPathComponent(
      "iris-ui-" + UUID().uuidString.lowercased())
    app.launchEnvironment["IRIS_UI_TEST_PROFILE_ROOT"] = profile.path
    app.launch()
    app.activate()
    defer {
      app.terminate()
      try? FileManager.default.removeItem(at: profile)
    }
    if !app.windows.firstMatch.waitForExistence(timeout: 2) {
      app.menuBars.menuBarItems["File"].click()
      app.menuItems["New Window"].click()
    }
    let grid = app.descendants(matching: .any).matching(identifier: "record-grid").firstMatch
    XCTAssertTrue(grid.waitForExistence(timeout: 15))
    let selectedRows = grid.checkBoxes.matching(
      NSPredicate(format: "identifier BEGINSWITH %@", "select-row-"))
    let original = selectedRows.firstMatch.identifier
    XCTAssertTrue(original.hasPrefix("select-row-"))
    app.buttons["new-record"].firstMatch.click()
    let title = app.sheets.firstMatch.textFields["field-title"]
    XCTAssertTrue(title.waitForExistence(timeout: 5))
    title.click()
    title.typeText("A place to start")
    app.buttons["done-record"].click()
    XCTAssertTrue(title.waitForNonExistence(timeout: 5))
    let duplicate = selectedRows.matching(NSPredicate(format: "identifier != %@", original))
      .firstMatch
    XCTAssertTrue(duplicate.waitForExistence(timeout: 5))
    XCTAssertEqual(duplicate.label, "Select A place to start")
    let duplicateCheckboxID = duplicate.identifier
    let duplicateID = String(duplicateCheckboxID.dropFirst("select-row-".count))
    let exactDuplicate = grid.checkBoxes[duplicateCheckboxID]
    exactDuplicate.click()

    let menu = app.descendants(matching: .any).matching(identifier: "workspace-menu").firstMatch
    menu.click()
    app.menuItems["select-loaded-rows"].click()
    let trashSelected = app.buttons["bulk-trash"]
    XCTAssertTrue(trashSelected.waitForExistence(timeout: 5))
    XCTAssertTrue(trashSelected.isEnabled)
    trashSelected.click()
    XCTAssertTrue(
      app.staticTexts["1 succeeded, 0 failed, 0 unattempted"].waitForExistence(timeout: 10))
    app.buttons["bulk-done"].click()
    XCTAssertTrue(exactDuplicate.waitForNonExistence(timeout: 5))
    XCTAssertTrue(grid.checkBoxes[original].exists)

    menu.click()
    app.menuItems["toggle-trash"].click()
    let openDuplicate = grid.buttons["grid-open-" + duplicateID]
    XCTAssertTrue(openDuplicate.waitForExistence(timeout: 5))
    XCTAssertFalse(grid.checkBoxes[original].exists)
    openDuplicate.click()
    let restore = app.buttons["trash-record"]
    XCTAssertTrue(restore.waitForExistence(timeout: 5))
    XCTAssertEqual(restore.label, "Restore record")
    XCTAssertTrue(restore.isEnabled)
    restore.click()
    XCTAssertTrue(openDuplicate.waitForNonExistence(timeout: 5))
    menu.click()
    app.menuItems["toggle-trash"].click()
    XCTAssertTrue(exactDuplicate.waitForExistence(timeout: 5))
    XCTAssertTrue(grid.checkBoxes[original].exists)
  }

  func testLoadedSelectionChangesAPropertyAndExportsSelection() throws {
    continueAfterFailure = false
    let app = XCUIApplication()
    app.launchArguments = ["--demo", "-ApplePersistenceIgnoreState", "YES"]
    app.launch()
    app.activate()
    defer { app.terminate() }
    if !app.windows.firstMatch.waitForExistence(timeout: 2) {
      app.menuBars.menuBarItems["File"].click()
      app.menuItems["New Window"].click()
    }
    let grid = app.descendants(matching: .any).matching(identifier: "record-grid").firstMatch
    XCTAssertTrue(grid.waitForExistence(timeout: 15))
    let menu = app.descendants(matching: .any).matching(identifier: "workspace-menu").firstMatch
    XCTAssertTrue(menu.waitForExistence(timeout: 15))
    menu.click()
    let select = app.menuItems["select-loaded-rows"]
    XCTAssertTrue(select.waitForExistence(timeout: 3))
    XCTAssertTrue(select.isEnabled)
    select.click()
    let apply = app.buttons["bulk-apply"]
    XCTAssertTrue(apply.waitForExistence(timeout: 5))
    XCTAssertFalse(apply.isEnabled)
    app.buttons["bulk-select-all"].click()
    let input = app.textFields["bulk-value"]
    XCTAssertTrue(input.waitForExistence(timeout: 3))
    input.click()
    input.typeText("Changed by selection")
    XCTAssertTrue(apply.isEnabled)
    apply.click()
    XCTAssertTrue(
      app.staticTexts["1 succeeded, 0 failed, 0 unattempted"].waitForExistence(timeout: 10))
    app.buttons["bulk-done"].click()
    XCTAssertTrue(app.staticTexts["Changed by selection"].waitForExistence(timeout: 5))
    menu.click()
    app.menuItems["select-loaded-rows"].click()
    app.buttons["bulk-select-all"].click()
    app.buttons["bulk-export"].click()
    XCTAssertTrue(app.buttons["record-export-save"].waitForExistence(timeout: 5))
    XCTAssertTrue(app.staticTexts["Selected rows"].exists)
    let shot = XCTAttachment(screenshot: app.windows.firstMatch.screenshot())
    shot.name = "native-selected-row-export"
    shot.lifetime = .keepAlways
    add(shot)
  }
}
