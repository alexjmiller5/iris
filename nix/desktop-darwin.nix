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
    accessOrigins = lib.mkOption {
      type = lib.types.listOf lib.types.str;
      default = [];
      description = "HTTPS identity origins allowed inside the Iris window.";
    };
  };

  config = lib.mkIf cfg.enable {
    assertions = [
      {
        assertion = isHttps cfg.workspaceUrl && lib.all isHttps cfg.accessOrigins;
        message = "Iris desktop requires HTTPS workspace and identity URLs.";
      }
    ];
    environment.systemPackages = [
      (pkgs.callPackage ./desktop.nix {
        inherit (cfg) workspaceUrl accessOrigins;
      })
    ];
  };
}
