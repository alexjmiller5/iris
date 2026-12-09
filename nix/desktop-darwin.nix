{ config, lib, pkgs, ... }:
let
  cfg = config.programs.iris-desktop;
  isHttps = value: lib.hasPrefix "https://" value;
in {
  options.programs.iris-desktop = {
    enable = lib.mkEnableOption "the Iris desktop workspace";
    workspaceUrl = lib.mkOption {
      type = lib.types.str;
      description = "HTTPS address of the Iris workspace to open.";
    };
    accessUrl = lib.mkOption {
      type = lib.types.str;
      default = "";
      description = "Optional HTTPS identity origin allowed inside the Iris window.";
    };
  };

  config = lib.mkIf cfg.enable {
    assertions = [
      {
        assertion = isHttps cfg.workspaceUrl && (cfg.accessUrl == "" || isHttps cfg.accessUrl);
        message = "Iris desktop requires HTTPS workspace and identity URLs.";
      }
      {
        assertion = !(config.programs.iris.enable or false);
        message = "Disable the legacy Iris app before enabling Iris desktop; both use Iris.app.";
      }
    ];
    environment.systemPackages = [
      (pkgs.callPackage ./desktop.nix {
        inherit (cfg) workspaceUrl accessUrl;
      })
    ];
  };
}
