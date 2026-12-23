from decimal import Decimal
from typing import Literal

from pydantic import BaseModel, Field, field_validator


class Login(BaseModel):
    phone: str = Field(min_length=6, max_length=20)
    password: str = Field(min_length=1, max_length=72)

    @field_validator("password")
    @classmethod
    def bcrypt_limit(cls, v):
        if len(v.encode()) > 72:
            raise ValueError("Password is too long")
        return v


class Register(Login):
    full_name: str = Field(min_length=2, max_length=100)
    password: str = Field(min_length=8, max_length=72)


class TopUp(BaseModel):
    amount: Decimal = Field(gt=0, le=50000, decimal_places=2)
    payment_channel: Literal["CASH", "BKASH", "NAGAD"]
