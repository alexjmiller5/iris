{
  description = "Iris Tauri desktop workspace and web development tools";
  inputs.nixpkgs.url = "github:NixOS/nixpkgs/2bd3427b41d10b8318383195efe502ed1baca6cd";
  # The development shell pins the Bun toolchain used by web CI.
  inputs.tooling.url = "github:NixOS/nixpkgs/8d5d270900d3fc75655ea2d9d248b234f6631439";

  outputs = { nixpkgs, tooling, ... }:
    let
      systems = [ "aarch64-darwin" "aarch64-linux" "x86_64-linux" ];
      darwinSystems = [ "aarch64-darwin" "x86_64-darwin" ];
      forSystems = names: f: nixpkgs.lib.genAttrs names (system: f nixpkgs.legacyPackages.${system});
      desktopModule = ./nix/desktop-darwin.nix;
    in {
      packages = forSystems darwinSystems (pkgs:
        let package = pkgs.callPackage ./nix/desktop.nix {}; in {
          default = package;
          iris = package;
          iris-desktop = package;
        });
      darwinModules = {
        default = desktopModule;
        iris = desktopModule;
        desktop = desktopModule;
      };
      devShells = nixpkgs.lib.genAttrs systems (system:
        let pkgs = tooling.legacyPackages.${system}; in {
        default = assert pkgs.bun.version == "1.4.2"; pkgs.mkShellNoCC {
          packages = [ pkgs.bun pkgs.just pkgs.ripgrep pkgs.git ];
        };
      });
      checks = forSystems darwinSystems (pkgs: import ./nix/checks.nix {
        inherit pkgs desktopModule;
        package = pkgs.callPackage ./nix/desktop.nix {};
      });
    };
}
