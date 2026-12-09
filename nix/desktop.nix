{
  lib,
  rustPlatform,
  apple-sdk,
  makeWrapper,
  workspaceUrl ? "",
  accessOrigins ? [],
}:
rustPlatform.buildRustPackage {
  pname = "iris-desktop";
  version = "0.1.0";
  src = lib.cleanSource ../apps/desktop;
  cargoLock.lockFile = ../apps/desktop/Cargo.lock;
  nativeBuildInputs = [ makeWrapper ];
  buildInputs = [ apple-sdk ];

  postInstall = ''
    bundle="$out/Applications/Iris.app"
    mkdir -p "$bundle/Contents/MacOS" "$bundle/Contents/Resources"
    cp icons/Iris.icns "$bundle/Contents/Resources/"
    makeWrapper "$out/bin/iris-desktop" "$bundle/Contents/MacOS/Iris" \
      --set-default IRIS_WORKSPACE_URL ${lib.escapeShellArg workspaceUrl} \
      --set-default IRIS_ACCESS_ORIGINS ${lib.escapeShellArg (lib.concatStringsSep "," accessOrigins)}
    cat > "$bundle/Contents/Info.plist" <<'PLIST'
    <?xml version="1.0" encoding="UTF-8"?>
    <!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
    <plist version="1.0">
    <dict>
      <key>CFBundleName</key><string>Iris</string>
      <key>CFBundleDisplayName</key><string>Iris</string>
      <key>CFBundleExecutable</key><string>Iris</string>
      <key>CFBundleIdentifier</key><string>com.alexmiller.iris.desktop</string>
      <key>CFBundleIconFile</key><string>Iris.icns</string>
      <key>CFBundlePackageType</key><string>APPL</string>
      <key>CFBundleShortVersionString</key><string>0.1.0</string>
      <key>CFBundleVersion</key><string>1</string>
      <key>NSHighResolutionCapable</key><true/>
    </dict>
    </plist>
    PLIST
  '';

  meta = {
    description = "Iris web workspace in a native macOS window";
    homepage = "https://github.com/alexjmiller5/iris";
    platforms = lib.platforms.darwin;
    mainProgram = "iris-desktop";
  };
}
