"""Update and verify the authorized guest details with Shopify Checkout WebMCP."""

import re
from dataclasses import dataclass
from unicodedata import normalize

from shopify.security import normalize_text

from .diagnostics import Stage

ADDRESS_FIELDS = {
    "first_name": "first_name", "last_name": "last_name", "address1": "street_address",
    "address2": "extended_address", "city": "address_locality", "state": "address_region",
    "postal": "postal_code", "country": "address_country", "phone": "phone_number",
}

# JIS X 0401 prefecture names in code order.
# https://www.reinfolib.mlit.go.jp/help/apiManual/xit002/
JP_PREFECTURES = {
    "01": ("hokkaido", "北海道"),
    "02": ("aomori", "青森県"),
    "03": ("iwate", "岩手県"),
    "04": ("miyagi", "宮城県"),
    "05": ("akita", "秋田県"),
    "06": ("yamagata", "山形県"),
    "07": ("fukushima", "福島県"),
    "08": ("ibaraki", "茨城県"),
    "09": ("tochigi", "栃木県"),
    "10": ("gunma", "群馬県"),
    "11": ("saitama", "埼玉県"),
    "12": ("chiba", "千葉県"),
    "13": ("tokyo", "東京都"),
    "14": ("kanagawa", "神奈川県"),
    "15": ("niigata", "新潟県"),
    "16": ("toyama", "富山県"),
    "17": ("ishikawa", "石川県"),
    "18": ("fukui", "福井県"),
    "19": ("yamanashi", "山梨県"),
    "20": ("nagano", "長野県"),
    "21": ("gifu", "岐阜県"),
    "22": ("shizuoka", "静岡県"),
    "23": ("aichi", "愛知県"),
    "24": ("mie", "三重県"),
    "25": ("shiga", "滋賀県"),
    "26": ("kyoto", "京都府"),
    "27": ("osaka", "大阪府"),
    "28": ("hyogo", "兵庫県"),
    "29": ("nara", "奈良県"),
    "30": ("wakayama", "和歌山県"),
    "31": ("tottori", "鳥取県"),
    "32": ("shimane", "島根県"),
    "33": ("okayama", "岡山県"),
    "34": ("hiroshima", "広島県"),
    "35": ("yamaguchi", "山口県"),
    "36": ("tokushima", "徳島県"),
    "37": ("kagawa", "香川県"),
    "38": ("ehime", "愛媛県"),
    "39": ("kochi", "高知県"),
    "40": ("fukuoka", "福岡県"),
    "41": ("saga", "佐賀県"),
    "42": ("nagasaki", "長崎県"),
    "43": ("kumamoto", "熊本県"),
    "44": ("oita", "大分県"),
    "45": ("miyazaki", "宮崎県"),
    "46": ("kagoshima", "鹿児島県"),
    "47": ("okinawa", "沖縄県"),
}
JP_PREFECTURE_CODES = {
    label: f"jp-{code}"
    for code, names in JP_PREFECTURES.items()
    for label in (*names, code)
}


def address(data: dict, section: dict) -> dict:
    result = {field: data[name] for name, field in ADDRESS_FIELDS.items()}
    result["company"] = normalize_text(section.get("company"))
    if not re.fullmatch(r"[A-Z]{2}", result["address_country"]):
        raise ValueError("Use the two-letter country code for a checkout address.")
    phone = result["phone_number"]
    if phone and not re.fullmatch(r"\+[1-9][0-9]{6,14}", phone):
        raise ValueError("Use an E.164 phone number for a checkout address.")
    return result


def address_value(field: str, value: str, *, japan: bool = False) -> str:
    text = normalize("NFC", normalize_text(value)).casefold()
    if field == "postal_code":
        return text.replace(" ", "").replace("-", "")
    if field == "phone_number":
        return re.sub(r"[ ().-]", "", text)
    if field == "address_region" and japan:
        label = normalize("NFD", text).replace("\u0304", "").removesuffix(" prefecture")
        return JP_PREFECTURE_CODES.get(label, text)
    return text


def address_difference(actual: dict, approved: dict) -> str | None:
    japan = (
        approved.get("address_country") == "JP"
        and address_value("address_country", actual.get("address_country")) == "jp"
    )
    return next((
        field
        for field, value in approved.items()
        # Shopify can derive an omitted region from the supplied address.
        if (field != "address_region" or value)
        and address_value(field, actual.get(field), japan=japan) != address_value(field, value, japan=japan)
    ), None)


def shipping_method(state: dict) -> dict:
    methods = state.get("fulfillment", {}).get("methods", [])
    if not methods:
        return {}
    if len(methods) != 1 or methods[0].get("type") != "shipping":
        raise ValueError("Expected one Shopify shipping method.")
    return methods[0]


def shipping_groups(method: dict) -> dict:
    groups = {}
    for group in method.get("groups", []):
        identity = group["id"]
        if not isinstance(identity, str) or not identity or identity in groups:
            raise ValueError("Expected distinct Shopify shipping group IDs.")
        groups[identity] = group
    return groups


def approved_groups(method: dict, approved: dict) -> list[dict] | None:
    groups = shipping_groups(method)
    if groups.keys() != approved.keys():
        return None
    for identity, option in approved.items():
        current = groups[identity]
        available = current.get("options")
        option_id = option["selected_option_id"]
        if available is None:
            if current.get("selected_option_id") != option_id:
                return None
        elif not any(candidate.get("id") == option_id for candidate in available):
            return None
    return [{"id": identity, **option} for identity, option in approved.items()]


def shipping_matches(method: dict, approved: dict) -> bool:
    groups = shipping_groups(method)
    return groups.keys() == approved.keys() and all(
        groups[identity].get("selected_option_id") == option["selected_option_id"]
        and (groups[identity].get("selected_option_details") or {}) == option.get("selected_option_details", {})
        for identity, option in approved.items()
    )


def delivery_options(method: dict) -> dict:
    options = {}
    for group_id, group in shipping_groups(method).items():
        choices = []
        for option in group.get("options") or []:
            option_id = option.get("id")
            if not isinstance(option_id, str) or not option_id:
                raise ValueError("Expected a Shopify delivery option ID.")
            result = {"id": option_id}
            for field in ("title", "display_text"):
                label = option.get(field)
                if isinstance(label, str) and label.strip():
                    result[field] = " ".join(label.split())[:250]
            prices = [row.get("amount") for row in option.get("totals", []) if row.get("type") == "total"]
            if len(prices) == 1 and type(prices[0]) is int:
                result["amount"] = prices[0]
            choices.append(result)
        if len({choice["id"] for choice in choices}) != len(choices):
            raise ValueError("Expected distinct Shopify delivery option IDs.")
        selected = group.get("selected_option_id")
        if group.get("options") is None and isinstance(selected, str) and selected:
            choices = [{"id": selected}]
        options[group_id] = choices
    return options


def select_shipping(method: dict, requested: dict | None, options: dict) -> dict | None:
    groups = shipping_groups(method)
    if method and not groups:
        return None
    if requested is not None:
        return requested if approved_groups(method, requested) is not None else None
    selected = {}
    for group_id, group in groups.items():
        choice = group.get("selected_option_id")
        available = [option["id"] for option in options[group_id]]
        if available and choice not in available:
            choice = available[0] if len(available) == 1 else None
        if not isinstance(choice, str) or not choice:
            return None
        selected[group_id] = {"selected_option_id": choice}
        if choice == group.get("selected_option_id") and group.get("selected_option_details"):
            selected[group_id]["selected_option_details"] = group["selected_option_details"]
    return selected if approved_groups(method, selected) is not None else None


@dataclass(frozen=True, repr=False)
class Guest:
    email: str
    delivery: dict
    billing: dict
    same_as_delivery: bool

    @classmethod
    def from_profile(cls, profile: dict, data: dict):
        delivery = address(data["delivery"], profile["delivery"]) if profile.get("delivery") else {}
        same = data["billing_same_as_delivery"]
        billing = delivery if same else address(data["billing"], profile.get("billing") or {})
        return cls(data["email"], delivery, billing, same)

    def update(self, state: dict, groups: list[dict] | None) -> dict:
        update = {"buyer": {"email": self.email}}
        if self.delivery:
            method = {"type": "shipping", "destinations": [self.delivery]}
            if groups is not None:
                method["groups"] = groups
            update["fulfillment"] = {"methods": [method]}
        if not self.same_as_delivery:
            update["payment"] = {"instruments": [{"billing_address": self.billing}]}
        discounts = state.get("discounts", {}).get("codes")
        if discounts is not None:
            update["discounts"] = {"codes": discounts}
        declared = [
            {"key": field["key"], "value": False if field["key"] == "shop_pay_sign_up" else field["value"]}
            for field in state.get("declared_fields", []) if field.get("value") is not None
        ]
        if declared:
            update["declared_fields"] = declared
        return update

    def contact_issue(self, state: dict, method: dict) -> str | None:
        if state.get("buyer", {}).get("email", "").casefold() != self.email.casefold():
            return Stage.BUYER_EMAIL_MISMATCH
        if bool(self.delivery) != bool(method):
            return Stage.BUYER_SHIPPING_MODE_MISMATCH
        if self.delivery:
            destinations = method.get("destinations", [])
            if len(destinations) != 1 or not isinstance(destinations[0], dict):
                return Stage.BUYER_SHIPPING_ADDRESS_MISSING
            if field := address_difference(destinations[0], self.delivery):
                return f"buyer_shipping_address_mismatch.{field}"
        return None

    def contact_matches(self, state: dict, method: dict) -> bool:
        return self.contact_issue(state, method) is None

    def identity_issue(self, state: dict, method: dict) -> str | None:
        if issue := self.contact_issue(state, method):
            return issue
        instruments = state.get("payment", {}).get("instruments", [])
        billing = instruments[0].get("billing_address") if len(instruments) == 1 else None
        if not isinstance(billing, dict):
            return Stage.BUYER_BILLING_ADDRESS_MISSING
        if field := address_difference(billing, self.billing):
            return f"buyer_billing_address_mismatch.{field}"
        if any(field.get("value") is not False for field in state.get("declared_fields", [])
               if field.get("key") == "shop_pay_sign_up"):
            return Stage.BUYER_OPT_IN_MISMATCH
        return None

    def matches(self, state: dict, method: dict) -> bool:
        return self.identity_issue(state, method) is None
