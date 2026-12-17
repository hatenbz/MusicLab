#!/usr/bin/env python3
"""
generate_app_intents_metadata.py - Build Metadata.appintents indexes for the
app and its widget extension from swiftc's .swiftconstvalues output.

xtool's SwiftPM build emits .swiftconstvalues files but does not run Apple's
appintentsmetadataprocessor. iOS only discovers App Intents (including the
intents behind interactive Live Activity buttons) through the bundle's
Metadata.appintents index. This script writes that index in the Xcode 26.6
format (toolsVersion 17F113), matching xtool PR #397's AppIntentsMetadata.

Only the App Intent constructs used by MusicLab are indexed. Unexpected
conformances, parameter types, or properties raise an error instead of
silently writing an index that iOS would ignore.
"""

import argparse
import json
import plistlib
import re
import shutil
import sys
from collections import defaultdict
from pathlib import Path

TOOLS_VERSION = "17F113"

# System protocols that must be declared so the system runs the intent in the
# app's process instead of treating it as a regular shortcut action.
SYSTEM_PROTOCOLS = {
    "AppIntents.AudioRecordingIntent": "com.apple.link.systemProtocol.AudioRecording",
    "AppIntents.LiveActivityIntent": "com.apple.link.systemProtocol.SessionStarting",
}

PLAIN_CONFORMANCES = {
    "AppIntents.AppIntent",
    "AppIntents.SystemIntent",
    "AppIntents.PersistentlyIdentifiable",
    "AppIntents._SupportsAppDependencies",
}

ENTRY_FIELDS = {
    "allConformances",
    "associatedTypeAliases",
    "conformances",
    "file",
    "kind",
    "line",
    "mangledTypeName",
    "properties",
    "typeName",
}

OUTPUT_FLAGS = {
    "AppIntents.IntentResult": 0,
    "AppIntents.ProvidesDialog": 4,
}


def primitive(type_identifier):
    return {"primitive": {"wrapper": {"typeIdentifier": type_identifier}}}


PARAMETER_TYPES = {
    "Swift.Int": (
        primitive(2),
        [primitive(0), primitive(7), primitive(2)],
    ),
    "Swift.String": (
        primitive(0),
        [
            primitive(0),
            {
                "array": {
                    "wrapper": {
                        "capabilities": 3,
                        "memberValueType": primitive(2),
                    }
                }
            },
            primitive(2),
        ],
    ),
}

DEFAULTED_PARAMETER_ARGUMENTS = {
    "description",
    "default",
    "controlStyle",
    "inclusiveRange",
    "inputConnectionBehavior",
    "inputOptions",
}
RUNTIME_PARAMETER_ARGUMENTS = {"requestValueDialog"}

AVAILABILITY = {"LNPlatformNameWildcard": {"introducedVersion": "*"}}

APP_MODULES = ["MusicLab", "MusicLabActivity", "MusicLabCore"]
WIDGET_MODULES = ["MusicLabWidgets", "MusicLabActivity", "MusicLabCore"]


class Unsupported(Exception):
    pass


def localized(key):
    return {"alternatives": [], "key": key}


def latest_device_config(build_root):
    configs = [path for path in build_root.glob("*-iphoneos") if path.is_dir()]
    if not configs:
        raise SystemExit(
            f"No iphoneos build directory under {build_root}. Run `xtool dev build` first."
        )

    def newest_mtime(path):
        mtimes = [file.stat().st_mtime for file in path.rglob("*.swiftconstvalues")]
        return max(mtimes) if mtimes else 0

    return max(configs, key=newest_mtime)


def constvalues_files(config_dir, module):
    module_dir = re.sub(r"[^A-Za-z0-9_]", "_", module)
    objects_dir = config_dir / f"{module_dir}-t.build" / "Objects-normal"
    if not objects_dir.is_dir():
        raise SystemExit(f"Missing build directory for module {module}: {objects_dir}")
    arch_dir = objects_dir / "arm64"
    if not arch_dir.is_dir():
        arch_dirs = sorted(path for path in objects_dir.iterdir() if path.is_dir())
        if not arch_dirs:
            return []
        arch_dir = arch_dirs[0]
    return sorted(arch_dir.glob("*.swiftconstvalues"))


def read_entries(config_dir, modules):
    entries = []
    for module in modules:
        for path in constvalues_files(config_dir, module):
            with path.open("r", encoding="utf-8") as handle:
                entries.extend(json.load(handle))
    # Ignore entries for source files that were deleted but whose constvalues
    # output still lingers in the build directory.
    live_entries = []
    for entry in entries:
        source = entry.get("file")
        if source and not Path(source).exists():
            continue
        live_entries.append(entry)
    return live_entries


def property_named(entry, label):
    for prop in entry.get("properties", []):
        if prop.get("label") == label:
            return prop
    return None


def literal(prop, what):
    if prop is None:
        return None
    if prop.get("valueKind") != "RawLiteral":
        kind = prop.get("valueKind", "unknown")
        raise Unsupported(f"{what} is {kind}, only literals can be indexed")
    value = prop.get("value")
    if not isinstance(value, str):
        raise Unsupported(f"{what} is not a string literal")
    return value


def bool_literal(prop, what):
    value = literal(prop, what)
    if value is None:
        return None
    if value == "true":
        return True
    if value == "false":
        return False
    raise Unsupported(f"{what} is {value!r}, expected true or false")


def parameter(prop, intent_name):
    prop_type = prop.get("type", "")
    label = prop.get("label", "")
    if not prop_type.startswith("AppIntents.IntentParameter<") or not label.startswith("_"):
        return None
    name = label[1:]
    what = f"{intent_name}.{name}"
    if prop.get("valueKind") != "InitCall":
        raise Unsupported(f"{what} is not declared with @Parameter(...)")
    inner = prop_type[len("AppIntents.IntentParameter<"):-1]
    types = PARAMETER_TYPES.get(inner)
    if types is None:
        raise Unsupported(
            f"{what} is a {inner}, only Int and String parameters can be indexed"
        )

    title = None
    for argument in prop.get("value", {}).get("arguments", []):
        argument_label = argument.get("label", "")
        argument_kind = argument.get("valueKind")
        if argument_label == "title":
            title = literal(argument, f"{what}.title")
        elif argument_label in RUNTIME_PARAMETER_ARGUMENTS:
            continue
        elif argument_label in DEFAULTED_PARAMETER_ARGUMENTS:
            if argument_kind not in ("NilLiteral", "Runtime"):
                raise Unsupported(
                    f"{what} sets {argument_label} to {argument_kind}"
                )
        else:
            label_text = argument_label or "an unlabeled argument"
            raise Unsupported(f"{what} sets {label_text}")
    if title is None:
        raise Unsupported(f"{what} has no title")

    return {
        "capabilities": 0,
        "dynamicOptionsSupport": 0,
        "inputConnectionBehavior": 0,
        "isInput": False,
        "isOptional": False,
        "name": name,
        "resolvableInputTypes": [
            {"kindValue": 0, "valueType": value_type}
            for value_type in types[1]
        ],
        "title": localized(title),
        "typeSpecificMetadata": [],
        "valueType": types[0],
    }


def action(entry, shared_bundle_ids):
    type_name = entry["typeName"]
    identifier = type_name.split(".")[-1]
    parameters = []
    for prop in entry.get("properties", []):
        built = parameter(prop, type_name)
        if built is not None:
            parameters.append(built)

    if property_named(entry, "supportedModes") is not None:
        raise Unsupported(f"{type_name} sets supportedModes")
    title = literal(property_named(entry, "title"), f"{type_name}.title")
    if title is None:
        raise Unsupported(f"{type_name} has no title")
    description = literal(
        property_named(entry, "description"), f"{type_name}.description"
    )
    opens_app = bool_literal(
        property_named(entry, "openAppWhenRun"), f"{type_name}.openAppWhenRun"
    ) or False
    discoverable = bool_literal(
        property_named(entry, "isDiscoverable"), f"{type_name}.isDiscoverable"
    )
    if discoverable is None:
        discoverable = True

    protocols = []
    for conformance in entry.get("conformances", []):
        if conformance in SYSTEM_PROTOCOLS:
            protocols.append(SYSTEM_PROTOCOLS[conformance])
        elif conformance.startswith("AppIntents.") and conformance not in PLAIN_CONFORMANCES:
            raise Unsupported(f"{type_name} conforms to {conformance}")
    protocols.sort()
    protocol_metadata = []
    for protocol in protocols:
        protocol_metadata.extend([protocol, {"empty": {}}])

    output_flags = 0
    for alias in entry.get("associatedTypeAliases", []):
        if alias.get("typeAliasName") != "PerformResult":
            continue
        for requirement in alias.get("opaqueTypeProtocolRequirements", []):
            if requirement not in OUTPUT_FLAGS:
                raise Unsupported(f"{type_name} returns {requirement}")
            output_flags |= OUTPUT_FLAGS[requirement]

    mangled_name = entry.get("mangledTypeName")
    if not mangled_name:
        raise Unsupported(f"{type_name} has no mangled type name")
    module = type_name.split(".")[0]
    had_shared = {
        bundle_id: mangled_name
        for bundle_id in shared_bundle_ids.get(module, [])
    }

    result = {
        "assistantDefinedSchemaTraits": [],
        "assistantDefinedSchemas": [],
        "authenticationPolicy": 0,
        "availabilityAnnotations": AVAILABILITY,
        "effectiveBundleIdentifiers": [],
        "fullyQualifiedTypeName": type_name,
        "identifier": identifier,
        "isAuthPolExplicit": False,
        "isDiscoverable": discoverable,
        "mangledTypeName": mangled_name,
        "mangledTypeNameByBundleIdentifier": had_shared,
        "mangledTypeNameByBundleIdentifierV2": had_shared,
        "mangledTypeNameV2": mangled_name,
        "openAppWhenRun": opens_app,
        "outputFlags": output_flags,
        "parameters": parameters,
        "presentationStyle": 0,
        "requiredCapabilities": [],
        "supportedModes": 2 if opens_app else 1,
        "systemProtocolMetadata": protocol_metadata,
        "systemProtocolMetadataV2": protocol_metadata,
        "systemProtocols": protocols,
        "title": localized(title),
        "typeSpecificMetadata": [],
        "visibilityMetadata": {
            "assistantOnly": False,
            "isDiscoverable": discoverable,
        },
    }
    if description is not None:
        result["descriptionMetadata"] = {
            "descriptionText": localized(description),
            "searchKeywords": [],
        }
    return identifier, result


def build_metadata(entries, shared_bundle_ids):
    actions = {}
    for entry in entries:
        conformances = entry.get("conformances", [])
        app_intents_conformances = [
            value for value in conformances if value.startswith("AppIntents.")
        ]
        if not app_intents_conformances:
            continue

        unknown_keys = set(entry.keys()) - ENTRY_FIELDS
        if unknown_keys:
            raise Unsupported(
                f"{entry.get('typeName', '<unknown>')} has "
                + ", ".join(sorted(unknown_keys))
            )

        if "AppIntents.AppIntent" in conformances:
            identifier, value = action(entry, shared_bundle_ids)
            if identifier in actions:
                raise Unsupported(f"duplicate intent identifier {identifier}")
            actions[identifier] = value
        else:
            raise Unsupported(
                f"{entry.get('typeName', '<unknown>')} conforms to "
                + ", ".join(app_intents_conformances)
            )

    if not actions:
        return None

    metadata = {
        "actions": actions,
        "assistantEntities": [],
        "assistantIntentNegativePhrases": [],
        "assistantIntents": [],
        "autoShortcuts": [],
        "entities": {},
        "enums": [],
        "generator": {"name": "xcode-tools", "version": TOOLS_VERSION},
        "negativePhrases": [],
        "queries": {},
        "shortcutTileColor": 14,
        "version": 1,
    }
    action_data = json.dumps(
        metadata,
        sort_keys=True,
        separators=(",", ":"),
        ensure_ascii=False,
    ).encode("utf-8")
    version_data = (
        f'{{\n  "version" : "3.0",\n  "toolsVersion" : "{TOOLS_VERSION}"\n}}'
    ).encode("utf-8")
    return {
        "extract.actionsdata": action_data,
        "version.json": version_data,
    }


def write_index(directory, files):
    if directory.exists():
        shutil.rmtree(directory)
    directory.mkdir(parents=True)
    for name, data in files.items():
        (directory / name).write_bytes(data)


def bundle_id_from_plist(path):
    with path.open("rb") as handle:
        plist = plistlib.load(handle)
    bundle_id = plist.get("CFBundleIdentifier")
    if not bundle_id:
        raise SystemExit(f"Missing CFBundleIdentifier in {path}")
    return bundle_id


def main():
    repo_root = Path(__file__).resolve().parent.parent
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--build-root",
        default=str(
            repo_root
            / "MusicLab"
            / ".build"
            / "out"
            / "Intermediates.noindex"
            / "MusicLab.build"
        ),
    )
    parser.add_argument(
        "--app-bundle",
        default=str(repo_root / "MusicLab" / "xtool" / "MusicLab.app"),
    )
    parser.add_argument(
        "--app-bundle-id",
        default=str(repo_root / "MusicLab" / "Resources" / "Info.plist"),
    )
    parser.add_argument(
        "--widgets-bundle-id",
        default=str(repo_root / "MusicLab" / "Resources" / "MusicLabWidgets-Info.plist"),
    )
    args = parser.parse_args()

    build_root = Path(args.build_root)
    app_bundle = Path(args.app_bundle)
    widgets_bundle = app_bundle / "PlugIns" / "MusicLabWidgets.appex"

    if not app_bundle.is_dir():
        raise SystemExit(
            f"App bundle not found at {app_bundle}. Run `xtool dev build` first."
        )
    if not widgets_bundle.is_dir():
        raise SystemExit(
            f"Widget extension bundle not found at {widgets_bundle}. "
            "Run `xtool dev build` first."
        )

    def resolve_bundle_id(value):
        candidate = Path(value)
        if candidate.is_file():
            return bundle_id_from_plist(candidate)
        return value

    app_bundle_id = resolve_bundle_id(args.app_bundle_id)
    widgets_bundle_id = resolve_bundle_id(args.widgets_bundle_id)

    config_dir = latest_device_config(build_root)
    products = [
        ("app", app_bundle, app_bundle_id, APP_MODULES),
        ("widgets", widgets_bundle, widgets_bundle_id, WIDGET_MODULES),
    ]

    bundle_ids_by_module = defaultdict(list)
    for _, _, bundle_id, modules in products:
        for module in modules:
            bundle_ids_by_module[module].append(bundle_id)
    shared_bundle_ids = {
        module: sorted(set(bundle_ids))
        for module, bundle_ids in bundle_ids_by_module.items()
        if len(set(bundle_ids)) > 1
    }

    for name, bundle_dir, _, modules in products:
        entries = read_entries(config_dir, modules)
        try:
            files = build_metadata(entries, shared_bundle_ids)
        except Unsupported as error:
            raise SystemExit(f"Unsupported App Intent construct: {error}")
        if files is None:
            raise SystemExit(f"No App Intents found for {name} bundle")
        output_dir = bundle_dir / "Metadata.appintents"
        write_index(output_dir, files)
        count = len(json.loads(files["extract.actionsdata"])["actions"])
        print(
            f"✓ Wrote {output_dir} ({count} intent{'s' if count != 1 else ''})"
        )


if __name__ == "__main__":
    sys.exit(main())
