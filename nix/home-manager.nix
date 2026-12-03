{ config, lib, pkgs, ... }:
let cfg = config.programs.iris;
in {
  options.programs.iris = {
    enable = lib.mkEnableOption "Iris";
    package = lib.mkOption {
      type = lib.types.package;
      default = pkgs.callPackage ./package.nix {};
      defaultText = lib.literalExpression "pkgs.callPackage ./package.nix {}";
      description = "The immutable signed Iris release to install.";
    };
    sidebar = lib.mkOption {
      type = lib.types.nullOr (lib.types.submodule {
        options = {
          sections = lib.mkOption {
            type = lib.types.nullOr (lib.types.listOf (lib.types.enum [
              "recents" "pins" "tables" "systemTables"
            ]));
            default = null;
            description = "Visible sidebar sections in display order.";
          };
          pinnedTables = lib.mkOption {
            type = lib.types.nullOr (lib.types.listOf lib.types.str);
            default = null;
            description = "Table IDs to pin on this Mac in display order.";
          };
          tables = lib.mkOption {
            type = lib.types.nullOr (lib.types.listOf lib.types.str);
            default = null;
            description = "Visible ordinary table IDs in display order.";
          };
        };
      });
      default = null;
      description = "Declarative sidebar configuration for the installed Mac app.";
    };
  };
  config = lib.mkMerge [
    (lib.mkIf cfg.enable {
      assertions = [{
        assertion = pkgs.stdenv.hostPlatform.isDarwin;
        message = "programs.iris requires macOS; the web development shell also supports Linux.";
      }];
      home.packages = [ cfg.package ];
    })
    (lib.mkIf (cfg.sidebar != null) {
      xdg.configFile."iris/sidebar.json".text = builtins.toJSON cfg.sidebar;
    })
  ];
}
