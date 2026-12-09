{ pkgs, desktopModule, package }:
let
  inherit (pkgs) lib;
  evaluate = settings: (lib.evalModules {
    specialArgs = { inherit pkgs; };
    modules = [
      desktopModule
      {
        options.environment.systemPackages = lib.mkOption {
          type = lib.types.listOf lib.types.package;
          default = [];
        };
        options.assertions = lib.mkOption {
          type = lib.types.listOf lib.types.attrs;
          default = [];
        };
      }
      settings
    ];
  }).config;
  workspaceUrl = "https://iris.example.test/workspace";
  accessOrigins = [ "https://team.example.test" ];
  disabled = evaluate {};
  enabled = evaluate {
    programs.iris-desktop = {
      enable = true;
      inherit workspaceUrl accessOrigins;
    };
  };
  duplicateImport = evaluate {
    imports = [ desktopModule ];
    programs.iris-desktop.enable = false;
  };
  insecure = evaluate {
    programs.iris-desktop = {
      enable = true;
      workspaceUrl = "http://iris.example.test/workspace";
    };
  };
  configuredPackage = builtins.head enabled.environment.systemPackages;
in {
  darwin-module =
    assert disabled.environment.systemPackages == [];
    assert duplicateImport.environment.systemPackages == [];
    assert builtins.length enabled.environment.systemPackages == 1;
    assert configuredPackage.drvPath == (package.override { inherit workspaceUrl accessOrigins; }).drvPath;
    assert lib.all (entry: entry.assertion) enabled.assertions;
    assert !lib.all (entry: entry.assertion) insecure.assertions;
    pkgs.runCommand "iris-darwin-module-check" {} "touch $out";
  desktop-bundle = pkgs.runCommand "iris-desktop-bundle-check" {} ''
    bundle=${configuredPackage}/Applications/Iris.app
    test -x "$bundle/Contents/MacOS/Iris"
    test -s "$bundle/Contents/Resources/Iris.icns"
    /usr/bin/plutil -lint "$bundle/Contents/Info.plist"
    grep -F ${lib.escapeShellArg workspaceUrl} "$bundle/Contents/MacOS/Iris"
    grep -F ${lib.escapeShellArg (builtins.head accessOrigins)} "$bundle/Contents/MacOS/Iris"
    touch "$out"
  '';
}
